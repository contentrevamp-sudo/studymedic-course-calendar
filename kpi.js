// ==================== CLICKABLE DASHBOARD CARDS ====================
// Each of the four cards at the top of Home opens a list of the sessions behind its number.
// The lists themselves are worked out in loadHomeDashboard() (app.js) and kept in kpiLists.

const KPI_META = {
  running: {
    title: 'Confirmed sessions',
    desc: 'Confirmed classes from today onwards, in every batch. Classes still to be confirmed are under Pending.',
    chips: [['d7', 'Next 7 days'], ['d30', 'Next 30 days'], ['all', 'All']],
    chip: 'all'
  },
  assigned: {
    title: 'Assigned sessions',
    desc: 'Confirmed classes from today onwards that have a mentor.',
    chips: [['d7', 'Next 7 days'], ['d30', 'Next 30 days'], ['all', 'All']],
    chip: 'all'
  },
  today: {
    title: "Today's sessions",
    desc: 'Every class scheduled for today.',
    chips: [],
    chip: 'all'
  },
  pending: {
    title: 'Pending / unconfirmed',
    desc: 'Classes from today onwards that still need a mentor or a confirmation.',
    chips: [['all', 'All'], ['tbc', 'Mentor TBC'], ['unconf', 'Mentor set, not confirmed']],
    chip: 'all'
  }
};

const kpiState = { key: null, chip: 'all', limit: 200 };

function openKpiPanel(key) {
  const meta = KPI_META[key];
  if (!meta) return;
  kpiState.key = key;
  kpiState.chip = meta.chip;
  kpiState.limit = 200;
  document.getElementById('kpi-title').textContent = meta.title;
  document.getElementById('kpi-desc').textContent = meta.desc;
  document.getElementById('kpi-q').value = '';
  document.getElementById('modal-kpi').classList.remove('hidden');
  renderKpiPanel();
  setTimeout(() => document.getElementById('kpi-q').focus(), 30);
}

function closeKpiPanel() {
  document.getElementById('modal-kpi').classList.add('hidden');
  kpiState.key = null;
}

function setKpiChip(k) { kpiState.chip = k; kpiState.limit = 200; renderKpiPanel(); }
function kpiShowMore() { kpiState.limit += 200; renderKpiPanel(); }

function kpiAddDays(ymd, n) {
  const d = new Date(ymd + 'T00:00:00'); d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function kpiBatch(s) { return allBatchesCache.find(b => b.id === s.batch_id) || {}; }
function kpiMentors(s) {
  if (!hasMentor(s)) return 'Mentor TBC';
  return s.mentor_ids.map(id => (allMentorsCache.find(m => m.id === id) || {}).name || 'Doctor').join(', ');
}

// The sessions for the open card, after the chip and the search box.
function kpiFilteredRows() {
  const today = localDateStr();
  let rows = (kpiLists[kpiState.key] || []).slice();
  const c = kpiState.chip;
  if (c === 'upcoming') rows = rows.filter(s => s.session_date >= today);
  if (c === 'past') rows = rows.filter(s => s.session_date < today);
  if (c === 'd7' || c === 'd30') { const end = kpiAddDays(today, c === 'd7' ? 6 : 29); rows = rows.filter(s => s.session_date >= today && s.session_date <= end); }
  if (c === 'tbc') rows = rows.filter(s => !hasMentor(s));
  if (c === 'unconf') rows = rows.filter(s => hasMentor(s));
  const q = document.getElementById('kpi-q').value.trim().toLowerCase();
  if (q) {
    rows = rows.filter(s => {
      const b = kpiBatch(s);
      return [b.batch_code, b.batch_name, b.course_name, b.stream_name, s.session_no, s.session_name, kpiMentors(s), s.confirmation_status, fmtDMY(s.session_date)]
        .join(' ').toLowerCase().includes(q);
    });
  }
  const t = s => `${s.session_date} ${String(s.start_time || '')}`;
  // Already-held classes read newest first; everything else in calendar order.
  rows.sort((a, b) => c === 'past' ? t(b).localeCompare(t(a)) : t(a).localeCompare(t(b)));
  return rows;
}

function kpiStatusBadge(s) {
  const st = s.confirmation_status || 'To be confirmed';
  const cls = st === 'Confirmed' ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
    : st === 'Completed' ? 'bg-slate-100 text-slate-700 border-slate-300'
    : 'bg-amber-50 text-amber-800 border-amber-200';
  return `<span class="text-[11px] font-semibold px-2 py-0.5 rounded-full border whitespace-nowrap ${cls}">${esc(st)}</span>`;
}

function renderKpiPanel() {
  if (!kpiState.key) return;
  const meta = KPI_META[kpiState.key];
  const all = kpiLists[kpiState.key] || [];
  const today = localDateStr();
  const countFor = k => k === 'upcoming' ? all.filter(s => s.session_date >= today).length
    : k === 'past' ? all.filter(s => s.session_date < today).length
    : k === 'd7' || k === 'd30' ? all.filter(s => s.session_date >= today && s.session_date <= kpiAddDays(today, k === 'd7' ? 6 : 29)).length
    : k === 'tbc' ? all.filter(s => !hasMentor(s)).length
    : k === 'unconf' ? all.filter(s => hasMentor(s)).length
    : all.length;
  document.getElementById('kpi-chips').innerHTML = meta.chips.map(([k, label]) => {
    const on = kpiState.chip === k;
    return `<button type="button" onclick="setKpiChip('${k}')" aria-pressed="${on}"
      class="px-3 py-1.5 rounded-full border text-xs font-semibold ${on ? 'bg-blue-900 text-white border-blue-900' : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'}">
      ${esc(label)} <span class="${on ? 'text-blue-100' : 'text-slate-500'}">${countFor(k)}</span></button>`;
  }).join('');

  const rows = kpiFilteredRows();
  const body = document.getElementById('kpi-body');
  if (!rows.length) {
    body.innerHTML = `<p class="text-sm text-slate-500 text-center py-10">${all.length ? 'No sessions match.' : 'Nothing here right now.'}</p>`;
    return;
  }
  const shown = rows.slice(0, kpiState.limit);
  const groups = [];
  shown.forEach(s => {
    const g = groups[groups.length - 1];
    if (g && g.date === s.session_date) g.items.push(s); else groups.push({ date: s.session_date, items: [s] });
  });
  const dayName = d => new Date(d + 'T00:00:00').toLocaleDateString('en-GB', { weekday: 'short' });
  body.innerHTML = `<p class="text-xs text-slate-500">${rows.length} session${rows.length === 1 ? '' : 's'}${rows.length > shown.length ? ` · showing the first ${shown.length}` : ''} · click a session to open its batch</p>` +
    groups.map(g => `
    <section>
      <h4 class="text-xs font-bold uppercase tracking-wide text-slate-500 mb-1.5">${esc(dayName(g.date))}, ${esc(fmtDMY(g.date))}${g.date === today ? ' <span class="text-blue-800">· Today</span>' : ''}</h4>
      <div class="rounded-lg border border-slate-200 divide-y divide-slate-100 overflow-hidden">
        ${g.items.map(s => {
          const b = kpiBatch(s);
          const tbc = !hasMentor(s);
          return `<button type="button" onclick="kpiOpenBatch('${esc(s.batch_id)}')" class="kpi-row w-full text-left px-3 py-2.5 hover:bg-slate-50 flex flex-col md:flex-row items-start gap-x-4 gap-y-1">
            <span class="md:w-28 shrink-0 text-xs font-mono font-bold text-blue-800">${esc(String(s.start_time || '').slice(0, 5))}–${esc(String(s.end_time || '').slice(0, 5))} ${esc(s.timezone || '')}</span>
            <span class="flex-1 min-w-0 w-full">
              <span class="block font-semibold text-slate-900 text-sm">${esc(s.session_no || '')}${s.session_no && s.session_name ? ' · ' : ''}${esc(s.session_name || '')}</span>
              <span class="block text-xs text-slate-600"><b class="font-mono text-blue-900">${esc(b.batch_code || '-')}</b> ${esc(b.batch_name || '')}</span>
              <span class="block text-xs ${tbc ? 'text-amber-700 font-semibold' : 'text-slate-500'}">${esc(kpiMentors(s))}</span>
            </span>
            <span class="shrink-0">${kpiStatusBadge(s)}</span>
          </button>`;
        }).join('')}
      </div>
    </section>`).join('') +
    (rows.length > shown.length ? `<div class="text-center"><button type="button" onclick="kpiShowMore()" class="px-4 py-2 border border-slate-300 hover:bg-slate-100 text-slate-700 text-xs font-semibold rounded-lg">Show 200 more</button></div>` : '');
}

function kpiOpenBatch(batchId) {
  closeKpiPanel();
  openBatchWorkspace(batchId);
}

function downloadKpiList() {
  const rows = kpiFilteredRows();
  const head = ['Date', 'Start', 'End', 'Time zone', 'Batch ID', 'Batch', 'Course', 'Stream', 'Session No', 'Session', 'Mentor', 'Status'];
  const data = rows.map(s => {
    const b = kpiBatch(s);
    return [s.session_date, String(s.start_time || '').slice(0, 5), String(s.end_time || '').slice(0, 5), s.timezone || '',
      b.batch_code || '', b.batch_name || '', b.course_name || '', b.stream_name || '', s.session_no || '', s.session_name || '',
      kpiMentors(s), s.confirmation_status || ''];
  });
  const name = (KPI_META[kpiState.key] || {}).title || 'sessions';
  downloadCsv(`${name.replace(/[^A-Za-z0-9]+/g, '-')}_${localDateStr()}.csv`, [head, ...data]);
}

document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && kpiState.key) closeKpiPanel();
});
