// ==================== SCHEDULE SENT (Document Controller / SuperAdmin) ====================
// Each session has a "schedule sent" state:
//   Not sent       → nobody has sent this session's schedule yet
//   Sent           → sent; the date and time that were sent are remembered
//   Resend needed  → it was sent, then something that was sent changed: date, time, timezone,
//                    mentor, session / topic, or its status (cancelled, postponed, back to TBC).
//                    The database sets this and keeps a note of what changed (migration 027).
//                    Mark it Sent again after sending; changing it back clears it.
// Only a Confirmed session with a mentor can be marked as sent (18 Dec 2026). TBC / Postponed /
// Preponed / mentor-TBC sessions wait under "Waiting for confirmation". A cancelled session that had
// been sent shows as Resend needed until the cancellation is sent.
// Only Document Controllers and SuperAdmins can mark; the database ignores anyone else.

registerModule({ key: 'schedule_sent', name: 'Schedule Sent', category: 'Course Management', description: 'Mark session schedules as sent / resent', actions: ['view', 'edit'], sort: 60, tabs: ['sent'] });
const canMarkSent = () => can('schedule_sent', 'edit');
const sentState = { filter: 'todo', range: 'upcoming', batch: '', q: '', sel: new Set(), limit: 300, busy: false, msg: '' };
const SENT_COLS = 'id, sched_status, sched_sent_at, sched_sent_by, sched_sent_date, sched_sent_start, sched_sent_end, sched_note';

function schedStatusOf(s) { return s.sched_status || 'Not sent'; }

// Can this session's schedule be sent now? '' = yes, otherwise the reason (same rule as the database).
function sentBlockReason(s) {
  const st = s.confirmation_status;
  if (st === 'Cancelled') return s.sched_sent_date ? '' : 'Cancelled — never sent';
  if (st === 'Postponed' || st === 'Preponed') return `${st} — waiting for the mentor to re-confirm`;
  if (st !== 'Confirmed') return 'Still TBC — confirm it first';
  if (s.is_tbc || !(s.mentor_ids || []).length) return 'No mentor yet (mentor TBC)';
  return '';
}
const sentCanSend = s => !sentBlockReason(s);
// Shown on this page: live sessions, plus cancelled ones whose cancellation still has to be sent.
const sentInScope = s => !isOffSession(s) || schedStatusOf(s) === 'Resend needed';

// Badge used in the batch session table and on this page.
function schedBadge(s) {
  const st = schedStatusOf(s);
  if (st === 'Sent') {
    const when = s.sched_sent_at ? fmtDMY(String(s.sched_sent_at).slice(0, 10)) : '';
    const by = s.sched_sent_by ? (typeof staffNameOf === 'function' ? staffNameOf(s.sched_sent_by) : s.sched_sent_by) : '';
    return `<span class="sched-badge sched-sent" title="Sent${by ? ' by ' + esc(by) : ''}${when ? ' on ' + esc(when) : ''}">✓ Sent${when ? ` <span class="opacity-75 font-normal">${esc(when)}</span>` : ''}</span>`;
  }
  if (st === 'Resend needed') return `<span class="sched-badge sched-resend" title="${esc(s.sched_note || 'Changed after it was sent')}">⚠ Resend needed</span>`;
  return '<span class="sched-badge sched-none">Not sent</span>';
}

function sentRows() {
  const today = localDateStr();
  const until30 = (() => { const d = new Date(today + 'T00:00:00'); d.setDate(d.getDate() + 29); return localDateStr(d); })();
  let rows = (allSessionsCache || []).filter(sentInScope);
  if (sentState.range === 'upcoming') rows = rows.filter(s => s.session_date >= today);
  if (sentState.range === 'd30') rows = rows.filter(s => s.session_date >= today && s.session_date <= until30);
  const counts = { todo: 0, resend: 0, wait: 0, none: 0, sent: 0, all: rows.length };
  rows.forEach(s => {
    const st = schedStatusOf(s), ok = sentCanSend(s);
    if (st !== 'Sent' && ok) counts.todo++;
    if (st === 'Resend needed') counts.resend++;
    if (st !== 'Sent' && !ok) counts.wait++;
    if (st === 'Not sent') counts.none++;
    if (st === 'Sent') counts.sent++;
  });
  const f = sentState.filter;
  rows = rows.filter(s => {
    const st = schedStatusOf(s);
    return f === 'all' || (f === 'todo' && st !== 'Sent' && sentCanSend(s)) || (f === 'resend' && st === 'Resend needed')
      || (f === 'wait' && st !== 'Sent' && !sentCanSend(s)) || (f === 'none' && st === 'Not sent') || (f === 'sent' && st === 'Sent');
  });
  if (sentState.batch) rows = rows.filter(s => s.batch_id === sentState.batch);
  const q = sentState.q.trim().toLowerCase();
  if (q) rows = rows.filter(s => {
    const b = batchById(s.batch_id) || {};
    return [b.batch_code, b.batch_name, s.session_no, s.session_name, sentMentors(s), fmtDMY(s.session_date), s.sched_note].join(' ').toLowerCase().includes(q);
  });
  // Resend-needed first, then by date and time
  rows.sort((a, b) => (schedStatusOf(a) === 'Resend needed' ? 0 : 1) - (schedStatusOf(b) === 'Resend needed' ? 0 : 1)
    || `${a.session_date} ${a.start_time}`.localeCompare(`${b.session_date} ${b.start_time}`));
  return { rows, counts };
}

function sentMentors(s) {
  if (s.is_tbc || !(s.mentor_ids || []).length) return 'Mentor TBC';
  return s.mentor_ids.map(id => (allMentorsCache.find(m => m.id === id) || {}).name || 'Doctor').join(', ');
}

function renderSentTab() {
  const box = document.getElementById('home-tab-sent');
  if (!box) return;
  if (!canMarkSent()) {
    box.innerHTML = '<p class="bg-white rounded-xl border border-slate-200 p-6 text-sm text-slate-500">This page is for Document Controllers and SuperAdmins.</p>';
    return;
  }
  const { rows, counts } = sentRows();
  const shown = rows.slice(0, sentState.limit);
  [...sentState.sel].forEach(id => { if (!rows.some(s => s.id === id)) sentState.sel.delete(id); });

  // group by batch, keeping the order above
  const groups = [];
  const at = new Map();
  shown.forEach(s => {
    if (!at.has(s.batch_id)) { at.set(s.batch_id, groups.length); groups.push({ b: batchById(s.batch_id) || { id: s.batch_id }, items: [] }); }
    groups[at.get(s.batch_id)].items.push(s);
  });

  const chip = (k, label, n, tone) => `<button type="button" onclick="sentState.filter='${k}'; sentState.sel.clear(); sentState.limit=300; renderSentTab()" aria-pressed="${sentState.filter === k}"
    class="px-3 py-1.5 rounded-full border text-xs font-semibold ${sentState.filter === k ? 'bg-blue-900 text-white border-blue-900' : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'}">
    ${label} <span class="${sentState.filter === k ? 'text-blue-100' : tone || 'text-slate-500'}">${n}</span></button>`;
  const rangeBtn = (k, label) => `<button type="button" onclick="sentState.range='${k}'; sentState.sel.clear(); renderSentTab()" aria-pressed="${sentState.range === k}"
    class="px-3 py-1.5 text-xs font-semibold ${sentState.range === k ? 'bg-slate-800 text-white' : 'bg-white text-slate-700 hover:bg-slate-50'}">${label}</button>`;
  const batchOpts = [...new Map((allSessionsCache || []).filter(s => !isOffSession(s)).map(s => [s.batch_id, batchById(s.batch_id)])).values()]
    .filter(Boolean).sort((a, b) => String(a.batch_code).localeCompare(String(b.batch_code)));
  const nSel = sentState.sel.size;
  const today = localDateStr();

  const row = s => {
    const st = schedStatusOf(s);
    const checked = sentState.sel.has(s.id);
    const block = sentBlockReason(s);
    return `<tr class="${st === 'Resend needed' ? 'bg-orange-50/60' : ''} hover:bg-slate-50">
      <td class="px-3 py-2.5"><input type="checkbox" class="h-4 w-4" ${checked ? 'checked' : ''} ${block || st === 'Sent' ? 'disabled' : ''} onchange="sentToggleSel('${esc(s.id)}', this.checked)" aria-label="Select ${esc(s.session_no || 'session')}"></td>
      <td class="px-3 py-2.5 whitespace-nowrap"><span class="font-semibold text-slate-800">${esc(fmtDMY(s.session_date))}</span>${s.session_date === today ? ' <span class="text-[10px] font-bold text-blue-800">TODAY</span>' : ''}
        <div class="text-xs text-slate-500 font-mono">${esc(String(s.start_time).slice(0, 5))}–${esc(String(s.end_time).slice(0, 5))} ${esc(s.timezone || '')}</div></td>
      <td class="px-3 py-2.5"><span class="font-semibold text-slate-800">${esc(s.session_no || '')}</span>
        ${s.confirmation_status !== 'Confirmed' ? `<span class="ml-1 text-[10px] font-bold px-1.5 py-0.5 rounded ${s.confirmation_status === 'Cancelled' ? 'bg-slate-200 text-slate-700' : 'bg-amber-100 text-amber-800'}">${esc(statusLabel(s.confirmation_status))}</span>` : ''}
        <div class="text-xs text-slate-600">${esc(s.session_name || '')}</div></td>
      <td class="px-3 py-2.5 text-xs ${s.is_tbc || !(s.mentor_ids || []).length ? 'text-orange-700 font-semibold' : 'text-slate-700'}">${esc(sentMentors(s))}</td>
      <td class="px-3 py-2.5">${schedBadge(s)}${s.sched_note && st === 'Resend needed' ? `<div class="text-[11px] text-orange-800 mt-1">${esc(s.sched_note)}</div>` : ''}</td>
      <td class="px-3 py-2.5 text-right whitespace-nowrap">
        ${st === 'Sent'
          ? `<button type="button" onclick="sentMark(['${esc(s.id)}'], 'Not sent')" class="px-2.5 py-1 rounded-lg border border-slate-300 text-slate-600 hover:bg-slate-50 text-xs font-semibold" title="Undo: mark as not sent">Undo</button>`
          : block ? `<span class="inline-block px-2.5 py-1 rounded-lg bg-slate-100 text-slate-500 text-xs font-semibold cursor-not-allowed" title="${esc(block)}">⏳ ${esc(block.split(' — ')[0])}</span>`
          : `<button type="button" onclick="sentMark(['${esc(s.id)}'], 'Sent')" class="px-3 py-1.5 rounded-lg ${st === 'Resend needed' ? 'bg-orange-600 hover:bg-orange-700' : 'bg-blue-900 hover:bg-blue-800'} text-white text-xs font-bold">${s.confirmation_status === 'Cancelled' ? '✓ Cancellation sent' : st === 'Resend needed' ? '✓ Mark resent' : '✓ Mark sent'}</button>`}
      </td></tr>`;
  };

  box.innerHTML = `
    <div class="bg-white rounded-xl border border-slate-200 shadow-sm">
      <div class="p-4 md:p-5 border-b border-slate-100 space-y-3">
        <div class="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 class="text-lg font-bold text-slate-900">📨 Schedule Sent</h2>
            <p class="text-xs text-slate-500">Only <b>confirmed</b> sessions with a mentor can be sent; TBC, postponed and preponed ones wait until they are confirmed.
              If anything that was sent changes later (date, time, mentor, topic or status, e.g. cancelled), the session comes back here as <b class="text-orange-700">Resend needed</b> with what changed.</p>
          </div>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          ${chip('todo', 'To send', counts.todo, counts.todo ? 'text-red-700' : '')}
          ${chip('resend', '⚠ Resend needed', counts.resend, counts.resend ? 'text-orange-700' : '')}
          ${chip('wait', '⏳ Waiting for confirmation', counts.wait)}
          ${chip('none', 'Not sent', counts.none)}
          ${chip('sent', '✓ Sent', counts.sent)}
          ${chip('all', 'All', counts.all)}
          <span class="mx-1 h-5 w-px bg-slate-200 hidden sm:inline-block"></span>
          <div class="inline-flex rounded-lg border border-slate-300 overflow-hidden" role="group" aria-label="Dates">
            ${rangeBtn('upcoming', 'From today')}${rangeBtn('d30', 'Next 30 days')}${rangeBtn('all', 'Include past')}
          </div>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <select onchange="sentState.batch=this.value; sentState.sel.clear(); renderSentTab()" class="px-3 py-2 border border-slate-300 rounded-lg text-sm max-w-full">
            <option value="">All batches</option>
            ${batchOpts.map(b => `<option value="${esc(b.id)}" ${sentState.batch === b.id ? 'selected' : ''}>${esc(b.batch_code)} — ${esc(b.batch_name)}</option>`).join('')}
          </select>
          <input id="sent-q" type="search" value="${esc(sentState.q)}" oninput="sentState.q=this.value; clearTimeout(window.__sentT); window.__sentT=setTimeout(() => { renderSentTab(); const i=document.getElementById('sent-q'); i.focus(); i.setSelectionRange(i.value.length, i.value.length); }, 250)"
            placeholder="Search batch, topic, mentor…" class="flex-1 min-w-[180px] px-3 py-2 border border-slate-300 rounded-lg text-sm">
        </div>
        ${sentState.msg ? `<p class="text-xs font-semibold ${sentState.msg.startsWith('Error') ? 'text-red-700' : 'text-emerald-700'}" role="status">${esc(sentState.msg)}</p>` : ''}
        <div class="${nSel ? '' : 'hidden'} flex flex-wrap items-center gap-2 p-2.5 rounded-lg bg-blue-50 border border-blue-200">
          <span class="text-sm font-semibold text-blue-900">${nSel} selected</span>
          <button type="button" onclick="sentMark([...sentState.sel], 'Sent')" ${sentState.busy ? 'disabled' : ''} class="px-3 py-1.5 rounded-lg bg-blue-900 hover:bg-blue-800 text-white text-xs font-bold disabled:opacity-50">✓ Mark selected as sent</button>
          <button type="button" onclick="sentState.sel.clear(); renderSentTab()" class="px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-700 text-xs font-semibold">Clear selection</button>
        </div>
      </div>
      <div class="p-4 md:p-5 space-y-5">
        ${!rows.length ? `<p class="text-sm text-slate-500 text-center py-8">${sentState.filter === 'todo' ? '✓ Nothing to send right now.' : 'No sessions match.'}</p>` : groups.map(g => {
          const ids = g.items.filter(s => schedStatusOf(s) !== 'Sent' && sentCanSend(s)).map(s => s.id);
          const allSel = ids.length && ids.every(id => sentState.sel.has(id));
          return `<section>
            <div class="flex flex-wrap items-center justify-between gap-2 mb-2">
              <div class="min-w-0">
                <button type="button" onclick="openBatchWorkspace('${esc(g.b.id)}')" class="text-left hover:underline">
                  <span class="font-mono text-xs font-bold text-blue-800">${esc(g.b.batch_code || '')}</span>
                  <span class="font-semibold text-slate-800 text-sm">${esc(g.b.batch_name || '')}</span></button>
                <span class="text-xs text-slate-500"> · ${g.items.length} session${g.items.length === 1 ? '' : 's'}</span>
              </div>
              ${ids.length ? `<button type="button" onclick="sentMark(${esc(JSON.stringify(ids))}, 'Sent')" class="px-3 py-1.5 rounded-lg border border-blue-300 bg-white text-blue-900 hover:bg-blue-50 text-xs font-bold">✓ Mark these ${ids.length} as sent</button>` : ''}
            </div>
            <div class="overflow-x-auto rounded-lg border border-slate-200">
              <table class="w-full text-sm">
                <thead class="bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500"><tr>
                  <th class="px-3 py-2 w-8"><input type="checkbox" class="h-4 w-4" ${allSel ? 'checked' : ''} ${ids.length ? '' : 'disabled'} onchange="sentToggleGroup(${esc(JSON.stringify(ids))}, this.checked)" aria-label="Select all in ${esc(g.b.batch_code || 'batch')}"></th>
                  <th class="px-3 py-2 text-left">Date &amp; time</th><th class="px-3 py-2 text-left">Session</th><th class="px-3 py-2 text-left">Mentor</th>
                  <th class="px-3 py-2 text-left">Schedule</th><th class="px-3 py-2"></th></tr></thead>
                <tbody class="divide-y divide-slate-100">${g.items.map(row).join('')}</tbody>
              </table>
            </div>
          </section>`; }).join('')}
        ${rows.length > shown.length ? `<div class="text-center"><button type="button" onclick="sentState.limit += 300; renderSentTab()" class="px-4 py-2 border border-slate-300 rounded-lg text-xs font-semibold text-slate-700">Show more (${rows.length - shown.length} left)</button></div>` : ''}
      </div>
    </div>`;
  if (typeof labelTables === 'function') labelTables(box);
}

function sentToggleSel(id, on) { if (on) sentState.sel.add(id); else sentState.sel.delete(id); renderSentTab(); }
function sentToggleGroup(ids, on) { ids.forEach(id => on ? sentState.sel.add(id) : sentState.sel.delete(id)); renderSentTab(); }

async function sentMark(ids, status) {
  if (!canMarkSent() || !ids || !ids.length || sentState.busy) return;
  if (status === 'Sent') {   // only confirmed sessions with a mentor (the database refuses the rest)
    const skipped = ids.filter(id => { const s = (allSessionsCache || []).find(x => x.id === id); return s && !sentCanSend(s); });
    ids = ids.filter(id => !skipped.includes(id));
    skipped.forEach(id => sentState.sel.delete(id));
    if (!ids.length) { sentState.msg = 'Error: none of these can be sent yet — they are not confirmed (TBC / postponed / preponed) or have no mentor.'; return renderSentTab(); }
  }
  sentState.busy = true; sentState.msg = ''; renderSentTab();
  let done = 0, err = null;
  for (let i = 0; i < ids.length; i += 200) {
    const part = ids.slice(i, i + 200);
    const { data, error } = await db.from('live_sessions').update({ sched_status: status }).in('id', part).select(SENT_COLS);
    if (error) { err = error; break; }
    (data || []).forEach(r => { const s = (allSessionsCache || []).find(x => x.id === r.id); if (s) Object.assign(s, r); });
    done += (data || []).filter(r => r.sched_status === status).length;
  }
  sentState.busy = false;
  ids.forEach(id => sentState.sel.delete(id));
  sentState.msg = err ? 'Error: ' + err.message
    : done < ids.length ? `Error: only ${done} of ${ids.length} were updated. Only Document Controllers and SuperAdmins can mark schedules.`
    : status === 'Sent' ? `✓ ${done} session${done === 1 ? '' : 's'} marked as sent.` : `${done} session${done === 1 ? '' : 's'} set back to not sent.`;
  renderSentTab();
  updateSentBadge();
}

// Small count on the sidebar item: sessions from today that still need sending.
function updateSentBadge() {
  const el = document.getElementById('sb-sent-badge');
  if (!el) return;
  const today = localDateStr();
  const n = canMarkSent() ? (allSessionsCache || []).filter(s => sentInScope(s) && s.session_date >= today && schedStatusOf(s) !== 'Sent' && sentCanSend(s)).length : 0;
  const resend = canMarkSent() ? (allSessionsCache || []).some(s => sentInScope(s) && s.session_date >= today && schedStatusOf(s) === 'Resend needed') : false;
  sentStrip();
  el.textContent = n > 99 ? '99+' : String(n);
  el.classList.toggle('hidden', !n);
  el.classList.toggle('is-alert', resend);
}

(function sentWire() {
  const lh = window.loadHomeDashboard;
  if (typeof lh === 'function') window.loadHomeDashboard = async function () {
    const r = await lh.apply(this, arguments);
    updateSentBadge();
    if (typeof activeHomeTab !== 'undefined' && activeHomeTab === 'sent') renderSentTab();
    return r;
  };
})();


// ---------- Tell the Document Controller about schedules to resend ----------
const sentResendList = () => {
  if (!canMarkSent()) return [];
  const today = localDateStr();
  return (allSessionsCache || []).filter(s => sentInScope(s) && s.session_date >= today && schedStatusOf(s) === 'Resend needed');
};
// Bar above the dashboard cards.
function sentStrip() {
  const el = document.getElementById('sent-strip');
  if (!el) return;
  const list = (typeof activeHomeTab === 'undefined' || activeHomeTab !== 'sent') ? sentResendList() : [];
  const ready = list.filter(sentCanSend).length;
  if (!list.length) { el.classList.add('hidden'); el.innerHTML = ''; return; }
  el.innerHTML = `<button type="button" onclick="sentState.filter='resend'; switchHomeTab('sent')" class="sent-strip-btn">
    <span class="text-lg" aria-hidden="true">📨</span>
    <span class="flex-1 text-left"><b>${list.length} session${list.length === 1 ? '' : 's'} changed after the schedule was sent</b>
      <span class="hidden sm:inline"> — ${ready ? `${ready} ready to resend` : 'waiting for confirmation before resending'}.</span></span>
    <span class="font-semibold whitespace-nowrap">Review →</span></button>`;
  el.classList.remove('hidden');
}
// Bell: one alert per session and change (a new change alerts again).
function sentWireBell() {
  if (typeof buildNotifications !== 'function' || window.__sentBellWired) return;
  window.__sentBellWired = true;
  const orig = buildNotifications;
  window.buildNotifications = async function () {
    const items = await orig.apply(this, arguments);
    try {
      sentResendList().forEach(s => {
        const b = batchById(s.batch_id) || {};
        const ok = sentCanSend(s);
        items.push({ key: `resend:${s.id}:${s.sched_note || ''}`, sev: ok ? 'high' : 'med', ico: '📨',
          title: `Resend schedule: ${b.batch_code || ''} ${s.session_no || ''}`.trim(),
          text: `${(s.sched_note || 'Changed after it was sent').replace(/^Changed after sending: /, 'Changed: ')}${ok ? '' : ' · ' + sentBlockReason(s)}`,
          when: fmtDMY(s.session_date), sort: '1' + s.session_date,
          open: () => { showView('view-home'); sentState.filter = 'resend'; switchHomeTab('sent'); } });
      });
    } catch (e) { /* sessions not loaded yet */ }
    return items;
  };
}
if (typeof buildNotifications === 'function') sentWireBell(); else window.addEventListener('load', sentWireBell);

// Keep the bars above the cards up to date when moving between pages.
(function sentWireTabs() {
  const o = window.switchHomeTab;
  if (typeof o !== 'function') return;
  window.switchHomeTab = function () { const r = o.apply(this, arguments); try { sentStrip(); if (typeof chStrip === 'function') chStrip(); } catch (e) { /* not ready */ } return r; };
})();
