// ==================== CHANGE APPROVALS (reschedule / cancellation) ====================
// Table `session_changes`, migration 025. A Confirmed / Postponed / Preponed session, or one whose schedule has been
// sent, can't be moved or cancelled directly: the change is asked for and approved in this order
//   Coordinator asks → batch's Team Lead → Manager (change applied to the session) → Document Controller (updated in tracker)
// A Team Lead's request starts at the Manager; a Manager / Super Admin's change is applied at once.
// Until the Manager approves, the session keeps its current slot and shows "Under approval".
// The database enforces every step; this file shows the line, the actions and the bell alerts.

registerModule({ key: 'change_approvals', name: 'Change Approvals', category: 'Course Management',
  description: 'Reschedule / cancellation requests and their approval line (Team Lead → Manager → Document Controller)', actions: ['view'], sort: 65, tabs: ['approvals'] });

let chCache = [], chLoadedAt = 0;
const chState = { view: '', q: '' };   // '' = pick: Waiting for me if anything is, else Under approval
const CH_OPEN = ['Team Lead', 'Manager'];
const CH_REQUESTERS = ['Coordinator', 'TeamLead', 'Manager', 'SuperAdmin'];

const chName = id => (((typeof staffCache !== 'undefined' ? staffCache : []).find(u => u.user_id === id) || {}).full_name) || id || '';
const chBatch = id => (allBatchesCache || []).find(b => b.id === id);
const chSession = id => (allSessionsCache || []).find(s => s.id === id) || (typeof batchSessionsCache !== 'undefined' ? batchSessionsCache : []).find(s => s.id === id);
const chRole = () => (currentUser && currentUser.role) || '';
const chMe = () => (currentUser && currentUser.user_id) || '';
const chSlot = (d, s, e, tz) => d ? `${fmtDMY(d)} ${String(s || '').slice(0, 5)}–${String(e || '').slice(0, 5)} ${tz || ''}`.trim() : '';
const chWhen = t => t ? `${fmtDMY(String(t).slice(0, 10))} ${new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : '';

// Does moving / cancelling this session need approval?
function chNeedsApproval(s) {
  return !!s && (['Confirmed', 'Postponed', 'Preponed'].includes(s.confirmation_status) || (s.sched_status || 'Not sent') !== 'Not sent');
}
function chCanRequest() { return CH_REQUESTERS.includes(chRole()); }
const chMentorNames = (ids, tbc) => tbc || !(ids || []).length ? 'TBC' : ids.map(id => ((allMentorsCache || []).find(m => m.id === id) || {}).name || 'Doctor').join(', ');
// One line for what a request changes (cards, bell, tooltips).
function chWhatText(r) {
  if (r.kind === 'Cancel') return 'Cancellation';
  const parts = [];
  if (r.new_date) parts.push(`Reschedule to ${chSlot(r.new_date, r.new_start, r.new_end, r.new_tz)}`);
  if (r.new_tbc !== null && r.new_tbc !== undefined) parts.push(`Mentor ${chMentorNames(r.old_mentors, r.old_tbc)} → ${chMentorNames(r.new_mentors, r.new_tbc)}`);
  return parts.join(' · ') || 'Change';
}
function chOpenFor(sessionId) { return chCache.find(r => r.session_id === sessionId && CH_OPEN.includes(r.stage)); }

async function chLoad(force) {
  if (!force && chLoadedAt && Date.now() - chLoadedAt < 30000) return chCache;
  try {
    const { data, error } = await db.from('session_changes').select('*').order('requested_at', { ascending: false }).limit(500);
    if (!error) { chCache = data || []; chLoadedAt = Date.now(); }
  } catch (e) { console.warn('Change approvals could not load', e); }   // never block the page that asked
  chBadge();
  return chCache;
}

// What can I do with this request right now?
function chMyAction(r) {
  const role = chRole(), me = chMe(), b = chBatch(r.batch_id) || {};
  const own = r.requested_by === me && role !== 'SuperAdmin';
  if (r.stage === 'Team Lead' && !own && (role === 'SuperAdmin' || (role === 'TeamLead' && (b.team_lead_id === me || !b.team_lead_id)))) return 'approve';
  if (r.stage === 'Manager' && !own && ['Manager', 'SuperAdmin'].includes(role)) return 'approve';
  if (r.stage === 'Approved' && !r.dc_at && ['DocumentController', 'SuperAdmin'].includes(role)) return 'ack';
  return '';
}
const chWaitingForMe = () => chCache.filter(r => chMyAction(r));
// Withdraw only while nobody else has approved it yet (Super Admin can always). Same rule in the database (026).
function chCanWithdraw(r) {
  if (!CH_OPEN.includes(r.stage)) return false;
  if (chRole() === 'SuperAdmin') return true;
  return r.requested_by === chMe() && !(r.tl_at && r.tl_by !== r.requested_by);
}

// ---------- the approval line ----------
function chLine(r) {
  const b = chBatch(r.batch_id) || {};
  const step = (state, title, who, when, note) => {
    const ico = state === 'done' ? '✓' : state === 'now' ? '⏳' : state === 'no' ? '✕' : state === 'skip' ? '–' : '○';
    const cls = state === 'done' ? 'ch-done' : state === 'now' ? 'ch-now' : state === 'no' ? 'ch-no' : state === 'skip' ? 'ch-skip' : 'ch-todo';
    return `<li class="ch-step ${cls}"><span class="ch-dot">${ico}</span><div><div class="ch-title">${esc(title)}</div>
      ${who ? `<div class="ch-who">${esc(who)}${when ? ` · ${esc(chWhen(when))}` : ''}</div>` : ''}${note ? `<div class="ch-note">“${esc(note)}”</div>` : ''}</div></li>`;
  };
  const rej = r.stage === 'Rejected', wd = r.stage === 'Withdrawn';
  const tlSkipped = r.requested_role && r.requested_role !== 'Coordinator';
  const tlState = r.tl_at ? (tlSkipped ? 'skip' : 'done') : rej && r.rejected_stage === 'Team Lead' ? 'no' : r.stage === 'Team Lead' ? (wd ? 'todo' : 'now') : 'todo';
  const mgrState = r.mgr_at ? 'done' : rej && r.rejected_stage === 'Manager' ? 'no' : r.stage === 'Manager' ? (wd ? 'todo' : 'now') : 'todo';
  const dcState = r.dc_at ? 'done' : r.stage === 'Approved' ? 'now' : 'todo';
  const tlWho = tlSkipped ? `Not needed (raised by ${roleLabel(r.requested_role)})` : r.tl_at ? chName(r.tl_by) : rej && r.rejected_stage === 'Team Lead' ? `Rejected by ${chName(r.rejected_by)}` : `Waiting for ${b.team_lead_id ? chName(b.team_lead_id) : 'a Team Lead'}`;
  const mgrWho = r.mgr_at ? chName(r.mgr_by) : rej && r.rejected_stage === 'Manager' ? `Rejected by ${chName(r.rejected_by)}` : r.stage === 'Manager' ? 'Waiting for the Manager' : '';
  return `<ol class="ch-line">
    ${step('done', `Requested by ${roleLabel(r.requested_role)}`, chName(r.requested_by), r.requested_at)}
    ${step(tlState, 'Team Lead', tlWho, tlSkipped ? null : r.tl_at || (rej && r.rejected_stage === 'Team Lead' ? r.rejected_at : null), tlSkipped ? '' : (r.tl_note || (rej && r.rejected_stage === 'Team Lead' ? r.reject_note : '')))}
    ${step(mgrState, 'Manager', mgrWho, r.mgr_at || (rej && r.rejected_stage === 'Manager' ? r.rejected_at : null), r.mgr_note && !/^Raised by/.test(r.mgr_note) ? r.mgr_note : rej && r.rejected_stage === 'Manager' ? r.reject_note : '')}
    ${wd ? step('no', 'Withdrawn', chName(r.requested_by), r.withdrawn_at) : rej ? '' :
      step(r.applied_at ? 'done' : 'todo', 'Applied to the course calendar', r.applied_at ? 'Session updated' : '', r.applied_at)}
    ${wd || rej ? '' : step(dcState, 'Document Controller · tracker', r.dc_at ? chName(r.dc_by) : r.stage === 'Approved' ? 'Waiting to update the tracker' : '', r.dc_at, r.dc_note)}
  </ol>`;
}

function chStageChip(r) {
  const map = { 'Team Lead': ['Under approval · Team Lead', 'ch-chip-wait'], Manager: ['Under approval · Manager', 'ch-chip-wait'],
    Approved: [r.dc_at ? 'Approved · tracker updated' : 'Approved · tracker pending', r.dc_at ? 'ch-chip-ok' : 'ch-chip-dc'],
    Rejected: ['Rejected', 'ch-chip-no'], Withdrawn: ['Withdrawn', 'ch-chip-off'] };
  const [t, c] = map[r.stage] || [r.stage, ''];
  return `<span class="ch-chip ${c}">${esc(t)}</span>`;
}

function chCard(r) {
  const b = chBatch(r.batch_id) || {}, s = chSession(r.session_id) || {};
  const act = chMyAction(r);
  const mentorLine = r.new_tbc !== null && r.new_tbc !== undefined
    ? `<div class="mt-0.5">👤 Mentor: <span class="line-through text-slate-400">${esc(chMentorNames(r.old_mentors, r.old_tbc))}</span> → <b>${esc(chMentorNames(r.new_mentors, r.new_tbc))}</b></div>` : '';
  const what = r.kind === 'Cancel'
    ? `<span class="font-semibold text-red-700">Cancel</span> ${esc(chSlot(r.old_date, r.old_start, r.old_end, r.old_tz))}`
    : (r.new_date ? `<span class="line-through text-slate-400">${esc(chSlot(r.old_date, r.old_start, r.old_end, r.old_tz))}</span> → <b>${esc(chSlot(r.new_date, r.new_start, r.new_end, r.new_tz))}</b>
       ${r.new_status !== r.old_status ? `<span class="ch-chip ${r.new_status === 'Preponed' ? 'ch-chip-pre' : 'ch-chip-post'}">${esc(r.new_status)}</span>` : ''}`
       : `<span class="text-slate-600">${esc(chSlot(r.old_date, r.old_start, r.old_end, r.old_tz))}</span>`) + mentorLine;
  return `<div class="ch-card ${act ? 'ch-card-act' : ''}" id="ch-${esc(r.id)}">
    <div class="flex flex-wrap items-start justify-between gap-2">
      <div class="min-w-0">
        <div class="text-[11px] font-mono text-slate-500">${esc(b.batch_code || '')} · ${esc(s.session_no || '')}</div>
        <div class="font-semibold text-blue-950 text-sm">${esc(b.batch_name || 'Batch')}${s.session_name ? ` — <span class="font-normal text-slate-600">${esc(s.session_name)}</span>` : ''}</div>
        <div class="text-sm mt-1">${what}</div>
        <div class="text-xs text-slate-600 mt-1"><b>Reason:</b> ${esc(r.reason)}</div>
      </div>
      <div class="flex flex-col items-end gap-2">${chStageChip(r)}
        <div class="flex flex-wrap gap-1.5 justify-end">
          ${act === 'approve' ? `<button type="button" onclick="chDecide('${esc(r.id)}', true)" class="ch-btn ch-btn-ok">✓ Approve</button>
            <button type="button" onclick="chDecide('${esc(r.id)}', false)" class="ch-btn ch-btn-no">✕ Reject</button>` : ''}
          ${act === 'ack' ? `<button type="button" onclick="chAck('${esc(r.id)}')" class="ch-btn ch-btn-ok">✓ Updated in tracker</button>` : ''}
          ${chCanWithdraw(r) ? `<button type="button" onclick="chWithdraw('${esc(r.id)}')" class="ch-btn">Withdraw</button>` : ''}
          ${b.id ? `<button type="button" onclick="srchOpenSession('${esc(r.batch_id)}','${esc(r.session_id)}')" class="ch-btn">Open batch →</button>` : ''}
        </div>
      </div>
    </div>
    ${chLine(r)}
  </div>`;
}

// ---------- the page ----------
function chVisible(r) { return !visibleBatchIds || visibleBatchIds.size === 0 || visibleBatchIds.has(r.batch_id) || r.requested_by === chMe() || chMyAction(r); }

async function renderApprovalsTab() {
  const host = document.getElementById('home-tab-approvals');
  if (!host) return;
  if (!chLoadedAt) host.innerHTML = '<p class="text-sm text-slate-500 p-4">Loading…</p>';
  await chLoad(true);
  chStrip();
  const all = chCache.filter(chVisible);
  const me = chMe();
  const views = [
    ['mine', 'Waiting for me', all.filter(r => chMyAction(r))],
    ['open', 'Under approval', all.filter(r => CH_OPEN.includes(r.stage))],
    ['tracker', 'Approved · tracker pending', all.filter(r => r.stage === 'Approved' && !r.dc_at)],
    ['asked', 'My requests', all.filter(r => r.requested_by === me)],
    ['all', 'All', all]
  ];
  if (!views.find(v => v[0] === chState.view)) chState.view = views[0][2].length ? 'mine' : 'open';
  const q = chState.q.trim().toLowerCase();
  let list = views.find(v => v[0] === chState.view)[2];
  if (q) list = list.filter(r => { const b = chBatch(r.batch_id) || {}, s = chSession(r.session_id) || {};
    return [b.batch_code, b.batch_name, b.legacy_code, s.session_no, s.session_name, r.reason, chName(r.requested_by)].join(' ').toLowerCase().includes(q); });
  host.innerHTML = `
  <div class="space-y-4">
    <div class="bg-white rounded-xl border border-slate-200 p-4">
      <h2 class="text-base font-bold text-blue-950">Change Approvals</h2>
      <p class="text-xs text-slate-500 mt-0.5">Moving or cancelling a session that is Confirmed (or whose schedule has been sent) is approved in this order:
        <b>Coordinator</b> → <b>Team Lead</b> → <b>Manager</b> (the course calendar changes now) → <b>Document Controller</b> updates the tracker.
        A Team Lead's request goes straight to the Manager; a Manager's own change applies at once.</p>
      <div class="flex flex-wrap gap-2 mt-3 items-center">
        ${views.map(([k, label, l]) => `<button type="button" onclick="chState.view='${k}'; renderApprovalsTab()" class="ch-tab ${chState.view === k ? 'is-on' : ''}">${esc(label)} <span class="ch-count">${l.length}</span></button>`).join('')}
        <input type="search" value="${esc(chState.q)}" oninput="chState.q=this.value; clearTimeout(window._chQ); window._chQ=setTimeout(renderApprovalsTab, 250)" placeholder="Search batch, session, reason…" class="ml-auto border border-slate-300 rounded-lg px-3 py-1.5 text-sm w-full sm:w-64">
      </div>
    </div>
    ${list.length ? list.map(chCard).join('') : `<div class="bg-white rounded-xl border border-dashed border-slate-300 p-8 text-center text-sm text-slate-500">${
      chState.view === 'mine' ? 'Nothing is waiting for you. 🎉' : 'No requests here.'}</div>`}
  </div>`;
}

// ---------- actions ----------
async function chAfter(msg, sessionId) {
  await chLoad(true);
  // Refresh the sessions the change touched, so the calendar and lists show the new slot.
  const ids = [...new Set([sessionId, ...chCache.filter(r => r.updated_at && Date.now() - new Date(r.updated_at).getTime() < 60000).map(r => r.session_id)].filter(Boolean))];
  if (ids.length) {
    const { data } = await db.from('live_sessions').select('*').in('id', ids);
    (data || []).forEach(n => { const i = allSessionsCache.findIndex(x => x.id === n.id); if (i >= 0) allSessionsCache[i] = n; });
  }
  if (document.getElementById('home-tab-approvals') && !document.getElementById('home-tab-approvals').classList.contains('hidden')) renderApprovalsTab();
  if (typeof activeBatch !== 'undefined' && activeBatch && !document.getElementById('view-batch-workspace').classList.contains('hidden')) openBatchWorkspace(activeBatch.id);
  if (typeof refreshNotifications === 'function') refreshNotifications();
  if (msg) chToast(msg);
}
function chToast(msg) {
  let t = document.getElementById('ch-toast');
  if (!t) { t = document.createElement('div'); t.id = 'ch-toast'; t.className = 'ch-toast'; document.body.appendChild(t); }
  t.textContent = msg; t.classList.add('is-on');
  clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('is-on'), 4000);
}
async function chDecide(id, approve) {
  const r = chCache.find(x => x.id === id); if (!r) return;
  let note = '';
  if (approve) {
    if (r.stage === 'Manager' && !confirm('Approve this change? It will be applied to the course calendar now and sent to the Document Controller.')) return;
    note = window.prompt('Note (optional):', '') ;
    if (note === null) return;
  } else {
    note = window.prompt('Reason for rejecting (required):', '');
    if (note === null) return;
    if (!note.trim()) { alert('Please give a reason for rejecting.'); return; }
  }
  const { error } = await db.rpc('decide_session_change', { p_id: id, p_approve: approve, p_note: note });
  if (error) { alert(error.message); return; }
  chAfter(!approve ? 'Request rejected. The requester has been told.' : r.stage === 'Team Lead' ? 'Approved. Sent to the Manager.' : 'Approved and applied to the course calendar. Sent to the Document Controller.', r.session_id);
}
async function chWithdraw(id) {
  if (!confirm('Withdraw this request? The session stays as it is.')) return;
  const { error } = await db.rpc('withdraw_session_change', { p_id: id });
  if (error) { alert(error.message); return; }
  chAfter('Request withdrawn.');
}
async function chAck(id) {
  const note = window.prompt('Updated in your tracker. Note (optional, e.g. tracker row):', '');
  if (note === null) return;
  const { error } = await db.rpc('ack_session_change', { p_id: id, p_note: note });
  if (error) { alert(error.message); return; }
  chAfter('Marked as updated in the tracker.');
}

// Ask for a change (used by the session form, the table and the "Request change" window).
async function chSubmitRequest(sessionId, fields) {
  const { data, error } = await db.rpc('request_session_change', {
    p_session: sessionId, p_new_date: fields.cancel ? null : fields.date || null, p_new_start: fields.cancel ? null : fields.start || null,
    p_new_end: fields.cancel ? null : fields.end || null, p_new_tz: fields.cancel ? null : fields.tz || null, p_cancel: !!fields.cancel, p_reason: fields.reason,
    p_new_mentors: fields.cancel || !fields.mentors ? null : fields.mentors, p_mentor_tbc: fields.cancel || !fields.mentors ? null : !!fields.mentorTbc });
  if (error) return { error: error.message };
  const label = fields.cancel ? 'Cancellation' : data.kind === 'Mentor' ? 'Mentor change' : fields.mentors ? 'Reschedule and mentor change' : 'Reschedule';
  const msg = data.stage === 'Approved' ? `${label} applied (you approve as ${roleLabel(chRole())}). Sent to the Document Controller.`
    : `${label} sent for approval: ${data.stage === 'Team Lead' ? 'Team Lead → Manager' : 'Manager'}. The session stays as it is until approved.`;
  return { data, msg };
}

// ---------- "Request change" window (from the session table) ----------
function chOpenRequest(sessionId, cancel, kind) {
  const s = chSession(sessionId); if (!s) return;
  if (!chCanRequest()) { alert('Only the course coordinator, team lead or a manager can reschedule or cancel sessions.'); return; }
  const open = chOpenFor(sessionId);
  if (open) { alert(`A change for this session is already waiting for approval (${open.stage}). Withdraw it on the Change Approvals page to ask for a different one.`); return; }
  let m = document.getElementById('ch-modal');
  if (!m) { m = document.createElement('div'); m.id = 'ch-modal'; m.className = 'fixed inset-0 z-50 flex items-center justify-center p-4'; m.style.background = 'rgba(15, 23, 42, .45)'; document.body.appendChild(m); }
  const inp = 'w-full rounded-lg border border-slate-300 px-3 py-2 text-sm';
  const route = chRole() === 'Coordinator' ? 'Team Lead → Manager' : chRole() === 'TeamLead' ? 'Manager' : '';
  const k = cancel ? 'cancel' : kind || 'move';
  // Mentors mapped to this batch's course / stream (plus the session's own mentors), for "Change mentor".
  const b = chBatch(s.batch_id) || {};
  const tag = `${b.course_name} :: ${b.stream_name}`;
  const cur = s.is_tbc ? [] : (s.mentor_ids || []);
  const pool = (allMentorsCache || []).filter(m => (m.is_active && Array.isArray(m.courses) && m.courses.includes(tag)) || cur.includes(m.id))
    .sort((a, c) => String(a.name).localeCompare(String(c.name)));
  m.innerHTML = `<div class="bg-white rounded-2xl shadow-xl w-full p-5 space-y-3" style="max-width: 32rem" role="dialog" aria-modal="true" aria-labelledby="ch-m-title">
    <div class="flex items-start justify-between gap-3"><div>
      <h3 id="ch-m-title" class="font-bold text-blue-950">Request change · ${esc(s.session_no || '')}</h3>
      <p class="text-xs text-slate-500">${esc(s.session_name || '')} · now ${esc(chSlot(s.session_date, s.start_time, s.end_time, s.timezone))}</p></div>
      <button type="button" onclick="chCloseRequest()" class="text-slate-400 hover:text-slate-700 text-xl leading-none" aria-label="Close">×</button></div>
    <div class="flex gap-2 text-sm">
      <label class="ch-kind"><input type="radio" name="ch-kind" value="move" ${k === 'move' ? 'checked' : ''} onchange="chKindSync()"> Reschedule</label>
      <label class="ch-kind"><input type="radio" name="ch-kind" value="mentor" ${k === 'mentor' ? 'checked' : ''} onchange="chKindSync()"> Change mentor</label>
      <label class="ch-kind"><input type="radio" name="ch-kind" value="cancel" ${k === 'cancel' ? 'checked' : ''} onchange="chKindSync()"> Cancel session</label>
    </div>
    <div id="ch-m-mentor" class="${k === 'mentor' ? '' : 'hidden'}">
      <p class="text-xs font-semibold text-slate-700 mb-1">New mentor <span class="font-normal text-slate-500">(now: ${esc(chMentorNames(cur, s.is_tbc))})</span></p>
      <div class="max-h-44 overflow-y-auto border border-slate-200 rounded-lg p-2 grid grid-cols-1 sm:grid-cols-2 gap-1">
        ${pool.length ? pool.map(m => `<label class="flex items-center gap-2 text-sm"><input type="checkbox" class="ch-m-mentor h-4 w-4" value="${esc(m.id)}" ${cur.includes(m.id) ? 'checked' : ''} onchange="chKindSync()"> ${esc(m.name)}</label>`).join('')
          : '<p class="text-xs text-slate-500">No mentors are mapped to this stream.</p>'}
      </div>
      <label class="flex items-center gap-2 text-sm mt-2"><input type="checkbox" id="ch-m-tbc" class="h-4 w-4" ${s.is_tbc ? 'checked' : ''} ${NEEDS_MENTOR_STATUSES.includes(statusLabel(s.confirmation_status)) ? 'disabled title="A confirmed session needs a mentor"' : ''} onchange="chKindSync()"> Mentor TBC (no mentor yet)${NEEDS_MENTOR_STATUSES.includes(statusLabel(s.confirmation_status)) ? ' <span class="text-[11px] text-slate-500">— not allowed while Confirmed</span>' : ''}</label>
    </div>
    <div id="ch-m-move" class="grid grid-cols-2 gap-2 ${k === 'move' ? '' : 'hidden'}">
      <label class="text-xs font-semibold text-slate-700 col-span-2">New date<input type="date" id="ch-m-date" value="${esc(s.session_date)}" class="${inp}" onchange="chKindSync()"></label>
      <label class="text-xs font-semibold text-slate-700">Start<input type="time" id="ch-m-start" value="${esc(String(s.start_time).slice(0, 5))}" class="${inp}" onchange="chKindSync()"></label>
      <label class="text-xs font-semibold text-slate-700">End<input type="time" id="ch-m-end" value="${esc(String(s.end_time).slice(0, 5))}" class="${inp}" onchange="chKindSync()"></label>
      <label class="text-xs font-semibold text-slate-700 col-span-2">Timezone<select id="ch-m-tz" class="${inp} bg-white" onchange="chKindSync()">${Object.keys(TZ_OFFSET_MIN).map(z => `<option ${z === (s.timezone || 'IST') ? 'selected' : ''}>${z}</option>`).join('')}</select></label>
      <p id="ch-m-dir" class="col-span-2 text-[11px] text-slate-500"></p>
    </div>
    <label class="block text-xs font-semibold text-slate-700">Reason *<input type="text" id="ch-m-reason" maxlength="300" class="${inp}" placeholder="e.g., Mentor travelling, exam date moved"></label>
    <p class="text-[11px] text-slate-500">${route ? `Goes for approval: <b>${route}</b>. The session keeps its current slot until the Manager approves; then the Document Controller updates the tracker.` : 'You approve this yourself; it is applied now and sent to the Document Controller.'}</p>
    <p id="ch-m-err" class="hidden text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2"></p>
    <div class="flex justify-end gap-2">
      <button type="button" onclick="chCloseRequest()" class="px-4 py-2 border border-slate-300 rounded-lg text-sm font-semibold">Close</button>
      <button type="button" id="ch-m-send" onclick="chSendRequest('${esc(s.id)}')" class="px-4 py-2 bg-blue-900 hover:bg-blue-800 text-white rounded-lg text-sm font-semibold">${route ? 'Send for approval' : 'Apply change'}</button>
    </div></div>`;
  m.classList.remove('hidden');
  chKindSync();
  setTimeout(() => document.getElementById('ch-m-reason').focus(), 50);
}
function chCloseRequest() { const m = document.getElementById('ch-modal'); if (m) m.classList.add('hidden'); }
function chKindSync() {
  const kind = (document.querySelector('input[name="ch-kind"]:checked') || {}).value;
  const cancel = kind === 'cancel';
  document.getElementById('ch-m-move').classList.toggle('hidden', kind !== 'move');
  document.getElementById('ch-m-mentor').classList.toggle('hidden', kind !== 'mentor');
  if (kind !== 'move') return;
  const s = chSession((document.getElementById('ch-m-send').getAttribute('onclick').match(/'([^']+)'/) || [])[1]);
  const p = document.getElementById('ch-m-dir');
  if (!s || !p || cancel) return;
  const d = document.getElementById('ch-m-date').value, st = document.getElementById('ch-m-start').value, tz = document.getElementById('ch-m-tz').value;
  if (!d || !st) { p.textContent = ''; return; }
  const n = sessionUtcRange(d, st, st, tz)[0], o = sessionUtcRange(s.session_date, s.start_time, s.end_time, s.timezone || 'IST')[0];
  p.textContent = n > o ? 'Later than now → it will be marked Postponed.' : n < o ? 'Earlier than now → it will be marked Preponed.' : 'Same start time (only the end time changes).';
}
async function chSendRequest(sessionId) {
  const kind = (document.querySelector('input[name="ch-kind"]:checked') || {}).value;
  const cancel = kind === 'cancel';
  const err = document.getElementById('ch-m-err'), btn = document.getElementById('ch-m-send');
  const f = { cancel, reason: document.getElementById('ch-m-reason').value.trim() };
  if (kind === 'move') Object.assign(f, { date: document.getElementById('ch-m-date').value, start: document.getElementById('ch-m-start').value,
    end: document.getElementById('ch-m-end').value, tz: document.getElementById('ch-m-tz').value });
  if (kind === 'mentor') {
    f.mentorTbc = document.getElementById('ch-m-tbc').checked;
    f.mentors = f.mentorTbc ? [] : [...document.querySelectorAll('.ch-m-mentor:checked')].map(x => x.value);
    if (!f.mentorTbc && !f.mentors.length) { err.textContent = 'Choose the new mentor, or tick Mentor TBC.'; err.classList.remove('hidden'); return; }
    if ((f.mentorTbc || !f.mentors.length) && NEEDS_MENTOR_STATUSES.includes(statusLabel((chSession(sessionId) || {}).confirmation_status))) { err.textContent = 'A confirmed session needs a mentor, so it can\'t be changed to TBC. Choose another mentor, or set the session back to TBC first.'; err.classList.remove('hidden'); return; }
  }
  const show = t => { err.textContent = t; err.classList.remove('hidden'); };
  if (!f.reason) return show('Please give a reason for the change.');
  if (!cancel && typeof chClashCheck === 'function' && (kind === 'move' || (f.mentors && f.mentors.length))) {
    const clash = await chClashCheck(sessionId, f);
    if (clash) return show(clash);
  }
  btn.disabled = true; btn.textContent = 'Sending…';
  const res = await chSubmitRequest(sessionId, f);
  btn.disabled = false;
  if (res.error) { btn.textContent = 'Send for approval'; return show(res.error); }
  chCloseRequest();
  chAfter(res.msg, sessionId);
}

// Mentor clash check for a requested new slot (same rule as the session form).
async function chClashCheck(sessionId, f) {
  const s = chSession(sessionId); if (!s) return '';
  const mentors = f.mentors ? f.mentors : (s.is_tbc ? [] : (s.mentor_ids || []));
  if (!mentors.length) return '';
  const d = f.date || s.session_date, st = f.start || String(s.start_time).slice(0, 5), en = f.end || String(s.end_time).slice(0, 5), tz = f.tz || s.timezone || 'IST';
  const [ns, ne] = sessionUtcRange(d, st, en, tz);
  const { data } = await db.from('live_sessions').select('id, session_no, session_name, session_date, start_time, end_time, timezone, mentor_ids, batch_id')
    .overlaps('mentor_ids', mentors).gte('session_date', addDays(d, -1)).lte('session_date', addDays(d, 1)).neq('confirmation_status', 'Cancelled');
  const hit = (data || []).find(x => x.id !== s.id && (() => { const [a, b] = sessionUtcRange(x.session_date, x.start_time, x.end_time, x.timezone || 'IST'); return a < ne && ns < b; })());
  if (!hit) return '';
  const b = chBatch(hit.batch_id) || {};
  return `Mentor clash: already booked for "${hit.session_name || hit.session_no}" (${b.batch_code || ''}) on ${fmtDMY(hit.session_date)} ${String(hit.start_time).slice(0, 5)}–${String(hit.end_time).slice(0, 5)} ${hit.timezone}.`;
}

// ---------- sidebar badge + bell ----------
let chSig = '';
function chBadge() {
  chStrip();
  // Re-draw My Dashboard when the requests changed (it reads them for "Needs attention").
  const sig = chCache.map(r => r.id + r.stage + (r.dc_at ? 1 : 0)).join('|');
  if (sig !== chSig) {
    chSig = sig;
    const my = document.getElementById('home-tab-my');
    if (my && !my.classList.contains('hidden') && typeof renderMyDashboard === 'function') renderMyDashboard();
  }
  const el = document.getElementById('sb-approvals-badge');
  if (!el) return;
  const n = currentUser ? chWaitingForMe().length : 0;
  el.textContent = n > 99 ? '99+' : String(n);
  el.classList.toggle('hidden', !n);
  el.classList.add('is-alert');
}

// The bell (notifications.js) may load after this file: hook in once everything has loaded.
function chWire() {
  if (typeof buildNotifications !== 'function' || window.__chWired) return;
  window.__chWired = true;
  const orig = buildNotifications;
  window.buildNotifications = async function () {
    const items = await orig.apply(this, arguments);
    try {
      await chLoad();
      const me = chMe(), week = Date.now() - 7 * 864e5;
      const label = r => { const b = chBatch(r.batch_id) || {}, s = chSession(r.session_id) || {}; return `${b.batch_code || 'Batch'} ${s.session_no || ''}`.trim(); };
      const what = r => chWhatText(r).replace(/^./, c => c.toLowerCase());
      chCache.forEach(r => {
        const act = chMyAction(r);
        const go = () => { showView('view-home'); switchHomeTab('approvals'); };
        if (act === 'approve') items.push({ key: `chg:${r.id}:${r.stage}`, sev: 'high', ico: '🛂', title: `Approve ${r.kind === 'Cancel' ? 'cancellation' : r.kind === 'Mentor' ? 'mentor change' : 'reschedule'}: ${label(r)}`,
          text: `${chName(r.requested_by)} asks for ${what(r)}. Reason: ${r.reason}`, when: 'Waiting for you', sort: '0', open: go });
        else if (act === 'ack') items.push({ key: `chg:${r.id}:dc`, sev: 'high', ico: '📒', title: `Update tracker: ${label(r)}`,
          text: `Approved ${what(r)} — update your session tracker, then mark it done.`, when: 'Approved', sort: '0', open: go });
        // Outcomes for the requester, the batch's coordinator and team lead (last 7 days).
        const b = chBatch(r.batch_id) || {};
        const involved = [r.requested_by, b.coordinator_id, b.team_lead_id].includes(me) && r.requested_by !== null;
        const decidedAt = r.rejected_at || r.applied_at || (r.stage === 'Manager' ? r.tl_at : null);
        if (involved && !act && decidedAt && new Date(decidedAt).getTime() > week && !(r.requested_by === me && r.stage === 'Approved' && r.mgr_by === me)) {
          const t = r.stage === 'Rejected' ? `Rejected: ${label(r)}` : r.stage === 'Approved' ? `Approved: ${label(r)}` : `Team Lead approved: ${label(r)}`;
          const x = r.stage === 'Rejected' ? `${what(r)} rejected by ${chName(r.rejected_by)}: ${r.reject_note || ''}`
            : r.stage === 'Approved' ? `${what(r)} approved by the Manager and applied.${r.dc_at ? ' Tracker updated.' : ''}` : `${what(r)} now waiting for the Manager.`;
          items.push({ key: `chg:${r.id}:${r.stage}:${r.dc_at ? 1 : 0}`, sev: r.stage === 'Rejected' ? 'high' : 'info', ico: r.stage === 'Rejected' ? '⛔' : '✅', title: t, text: x, when: fmtDMY(String(decidedAt).slice(0, 10)), sort: String(decidedAt).slice(0, 10), open: go });
        }
      });
    } catch (e) { /* approvals not loaded */ }
    const rank = { high: 0, med: 1, info: 2 };
    items.sort((a, b) => (rank[a.sev] ?? 1) - (rank[b.sev] ?? 1) || String(a.sort || '').localeCompare(String(b.sort || '')));
    return items;
  };
}
if (typeof buildNotifications === 'function') chWire(); else window.addEventListener('load', chWire);


// ---------- Dashboard: "Needs attention" block and the strip above the cards ----------
// who: whose dashboard is shown; ids: their batches; all: the "Whole team" view.
function chAttnHtml(who, ids, all) {
  if (!chLoadedAt) return '';
  const meView = who === chMe();
  const mine = meView ? chWaitingForMe() : [];
  const mineIds = new Set(mine.map(r => r.id));
  const others = chCache.filter(r => CH_OPEN.includes(r.stage) && !mineIds.has(r.id) && (all || ids.has(r.batch_id) || r.requested_by === who));
  const go = `onclick="switchHomeTab('approvals')"`;
  const line = (r, verb) => { const b = chBatch(r.batch_id) || {}, s = chSession(r.session_id) || {};
    const what = r.kind === 'Cancel' ? 'Cancel' : r.kind === 'Mentor' ? `Mentor → ${chMentorNames(r.new_mentors, r.new_tbc)}` : `→ ${fmtDMY(r.new_date)} ${String(r.new_start || '').slice(0, 5)}`;
    return `<li><button type="button" ${go} class="text-left text-sm text-blue-800 hover:underline">${esc(verb(r))} · ${esc(b.batch_code || '')} · ${esc(s.session_no || '')} ${esc(what)}</button></li>`; };
  const block = (title, list, hint, verb, tone) => list.length ? `
    <div class="mb-3 last:mb-0 ${tone}"><p class="text-sm font-bold text-slate-800">${title} <span class="text-violet-700">(${list.length})</span> <span class="text-xs font-normal text-slate-500">— ${hint}</span></p>
      <ul class="mt-1 space-y-1">${list.slice(0, 6).map(r => line(r, verb)).join('')}
      ${list.length > 6 ? `<li><button type="button" ${go} class="text-xs text-slate-500 hover:underline">…and ${list.length - 6} more on Change Approvals</button></li>` : ''}</ul></div>` : '';
  return block('🛂 Approvals waiting for you', mine, 'Approve or reject on Change Approvals',
      r => chMyAction(r) === 'ack' ? 'Update tracker' : `Approve ${r.kind === 'Cancel' ? 'cancellation' : r.kind === 'Mentor' ? 'mentor change' : 'reschedule'}`, 'ch-attn-mine')
    + block('⏳ Changes under approval', others, meView ? 'In your batches or asked by you' : 'In these batches',
      r => `With ${r.stage}`, '');
}

function chStrip() {
  const el = document.getElementById('ch-strip');
  if (!el) return;
  const list = currentUser && (typeof activeHomeTab === 'undefined' || activeHomeTab !== 'approvals') ? chWaitingForMe() : [];
  if (!list.length) { el.classList.add('hidden'); el.innerHTML = ''; return; }
  const appr = list.filter(r => chMyAction(r) === 'approve').length, ack = list.length - appr;
  el.innerHTML = `<button type="button" onclick="switchHomeTab('approvals')" class="ch-strip-btn">
    <span class="text-lg" aria-hidden="true">🛂</span>
    <span class="flex-1 text-left"><b>${appr ? `${appr} approval${appr === 1 ? '' : 's'} waiting for you` : ''}${appr && ack ? ' · ' : ''}${ack ? `${ack} approved change${ack === 1 ? '' : 's'} to update in your tracker` : ''}</b>
      <span class="hidden sm:inline text-violet-700"> — sessions keep their old slot until approved.</span></span>
    <span class="font-semibold whitespace-nowrap">Review →</span></button>`;
  el.classList.remove('hidden');
}
