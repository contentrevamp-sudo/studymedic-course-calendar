// StudyMEDIC Course Calendar — extra modules
//   1. Calendar view (sessions + key dates, month grid)
//   2. Mentor Assignment Report (back-to-back, overloaded, no sessions)
//   3. Owners & Key Dates (coordinator / team lead per stream, batch counts, key dates)
// Uses the shared data loaded by app.js: allSessionsCache, allMentorsCache, allBatchesCache,
// visibleBatchIds, COURSE_STREAMS_MAP, currentUser, db, esc(), sessionUtcRange(), MONTHS.

let keyDatesCache = [];
let streamOwnersCache = [];
let staffCache = [];

const KEY_DATE_LABELS = [
  'Exam Date', 'Exam Registration Opens', 'Exam Registration Closes', 'Results Date',
  'Course Start', 'Course End', 'Mock Exam', 'Other'
];
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

async function loadExtraData() {
  const [k, o, s] = await Promise.all([
    db.from('stream_key_dates').select('*').order('event_date'),
    db.from('stream_owners').select('*'),
    db.rpc('list_staff')
  ]);
  keyDatesCache = k.data || [];
  streamOwnersCache = o.data || [];
  staffCache = s.data || [];
}

function renderExtraTab(tab) {
  if (tab === 'my' && typeof renderMyDashboard === 'function') renderMyDashboard();
  else if (tab === 'calendar') renderCalendar();
  else if (tab === 'report') renderMentorReport();
  else if (tab === 'streams') renderStreamsTab();
  else if (tab === 'activity') renderActivityTab();
  else if (tab === 'sent' && typeof renderSentTab === 'function') renderSentTab();
  else if (tab === 'approvals' && typeof renderApprovalsTab === 'function') renderApprovalsTab();
  else if (tab === 'mgmt' && typeof renderReportsTab === 'function') renderReportsTab();
  else if (tab === 'access' && typeof renderAccessPage === 'function') renderAccessPage();
  else if (tab === 'mentordir' && typeof renderMentorDirectory === 'function') renderMentorDirectory();
  else if (tab === 'teamdir' && typeof renderTeamDirectory === 'function') renderTeamDirectory(true);
  else if (tab === 'todo' && typeof renderTodoPage === 'function') renderTodoPage();
  else if (tab === 'tasks' && typeof renderTasksPage === 'function') { tasksCache = null; renderTasksPage(); }
  else if (tab === 'subs' && typeof renderSubsPage === 'function') renderSubsPage(true);
  else if (typeof PLANNED_PAGES !== 'undefined' && PLANNED_PAGES[tab]) renderPlannedPage(tab);
}

// ==================== SHARED HELPERS ====================
registerModule({ key: 'calendar', name: 'Calendar', category: 'Course Management', description: 'Month / week calendar of sessions', actions: ['view'], sort: 50, tabs: ['calendar'] });
registerModule({ key: 'mentor_report', name: 'Mentor Assignment Report', category: 'Mentor Hub', description: 'Mentor hours and assignments', actions: ['view', 'export'], sort: 80, tabs: ['report'] });
registerModule({ key: 'streams', name: 'Streams & Owners', category: 'Reports & Key Details', description: 'Stream owners (coordinator / team lead per stream)', actions: ['view', 'edit'], sort: 90, tabs: ['streams'] });
registerModule({ key: 'key_dates', name: 'Key Dates', category: 'Reports & Key Details', description: 'Exam, mock and revision dates. Creators can edit their own.', actions: ['view', 'create', 'edit', 'delete'], sort: 100, tabs: ['streams'] });
registerModule({ key: 'activity_log', name: 'Activity Log', category: 'Admin', description: 'History of every change and sign-in', actions: ['view', 'export'], sort: 130, tabs: ['activity'] });
const canManage = () => can('streams', 'edit');
const docKey = name => String(name || '').trim().toLowerCase();
const batchById = id => allBatchesCache.find(b => b.id === id);
const staffName = id => { const u = staffCache.find(x => x.user_id === id); return u ? u.full_name : id; };

function niceDate(iso) {
  if (!iso) return '-';
  const [y, m, d] = String(iso).split('-');
  return `${d}-${MONTHS[Number(m) - 1].slice(0, 3)}-${y}`;
}
function daysFromToday(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  const t = new Date(); t.setHours(0, 0, 0, 0);
  return Math.round((new Date(y, m - 1, d) - t) / 86400000);
}
function mondayOf(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() - ((dt.getDay() + 6) % 7));
  return localDateStr(dt);
}
// "19:00–20:30 IST · Antenatal care (MRCOG_P1_A)"
function sessionShort(s, batch) {
  const b = batch || batchById(s.batch_id) || {};
  const topic = s.session_name || s.session_no || 'Session';
  return `${String(s.start_time).slice(0, 5)}–${String(s.end_time).slice(0, 5)} ${s.timezone} · ${topic}${b.batch_name ? ` (${b.batch_name})` : ''}`;
}
// A key date applies to one batch (batch_id set) or to every batch in its stream.
// Key dates show the short Batch ID (e.g. SM-B-1002); the full batch name appears on hover.
const keyDateBatchName = k => { if (!k.batch_id) return ''; const b = batchById(k.batch_id); return b ? (b.batch_code || b.batch_name) : 'Batch'; };
const keyDateBatchFull = k => { const b = k.batch_id ? batchById(k.batch_id) : null; return b ? `${b.batch_code || ''} — ${b.batch_name}` : ''; };
const keyDateAppliesTo = (k, b) => k.batch_id ? k.batch_id === b.id : (k.course === b.course_name && k.stream === b.stream_name);
const isLiveAssigned = s => !isOffSession(s) && !s.is_tbc && Array.isArray(s.mentor_ids) && s.mentor_ids.length > 0;

// Streams tab counts: same rule as the dashboard (batchStage in app.js); "Active" = Running. Dropped batches aren't counted.
function batchStatus(b) { const st = batchStage(b); return st === 'Running' ? 'Active' : st; }

// Every course/stream pair the app knows about.
function allStreamPairs() {
  const seen = new Map();
  const add = (c, s) => { if (c && s) seen.set(`${c} :: ${s}`, { course: c, stream: s }); };
  Object.entries(COURSE_STREAMS_MAP).forEach(([c, list]) => list.forEach(s => add(c, s)));
  allBatchesCache.forEach(b => add(b.course_name, b.stream_name));
  streamOwnersCache.forEach(o => add(o.course, o.stream));
  keyDatesCache.forEach(k => add(k.course, k.stream));
  return [...seen.values()].sort((a, b) => a.course.localeCompare(b.course) || a.stream.localeCompare(b.stream));
}

function downloadCsv(filename, rows) {
  const csv = rows.map(r => r.map(v => `"${String(fmtDMYCell(v) ?? '').replace(/"/g, '""')}"`).join(',')).join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' }));
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

// ==================== 1. CALENDAR ====================
const calState = { month: null, course: 'ALL', stream: 'ALL', mentor: '', showSessions: true, showKeyDates: true, showCancelled: false, selected: null };

function calendarItemsByDate() {
  const map = {};
  const push = (d, item) => { (map[d] = map[d] || []).push(item); };
  const q = calState.mentor.trim().toLowerCase();
  const matchStream = (c, s) => (calState.course === 'ALL' || c === calState.course) && (calState.stream === 'ALL' || s === calState.stream);

  if (calState.showSessions) {
    allSessionsCache.forEach(s => {
      if (!isSuperAdmin() && !visibleBatchIds.has(s.batch_id)) return;
      if (!calState.showCancelled && s.confirmation_status === 'Cancelled') return;
      const b = batchById(s.batch_id) || {};
      if (!matchStream(b.course_name, b.stream_name)) return;
      const mentors = s.is_tbc ? 'TBC' : (s.mentor_ids || []).map(id => allMentorsCache.find(m => m.id === id)?.name || 'Doctor').join(', ') || 'Unassigned';
      if (q && !mentors.toLowerCase().includes(q)) return;
      push(s.session_date, { kind: 'session', s, b, mentors, sort: sessionUtcRange(s.session_date, s.start_time, s.end_time, s.timezone)[0] });
    });
  }
  if (calState.showKeyDates) {
    keyDatesCache.forEach(k => {
      if (!matchStream(k.course, k.stream)) return;
      // Spread multi-day key dates over every day they cover (max 60 days).
      let d = k.event_date;
      const last = k.end_date || k.event_date;
      for (let i = 0; i < 60 && d <= last; i++) { push(d, { kind: 'key', k, sort: -Infinity }); d = addDays(d, 1); }
    });
  }
  // Key dates first, then sessions in real time order (so 17:10 GMT sorts after 21:00 IST).
  Object.values(map).forEach(list => list.sort((a, b) => a.sort - b.sort));
  return map;
}

function sessionColour(s) {
  if (s.confirmation_status === 'Cancelled') return 'bg-slate-100 text-slate-500 line-through';
  if (s.confirmation_status === 'Postponed') return 'bg-orange-50 text-orange-800';
  if (s.is_tbc || isTbcStatus(s.confirmation_status)) return 'bg-amber-50 text-amber-800';
  if (s.confirmation_status === 'Preponed') return 'bg-teal-50 text-teal-800';
  if (s.confirmation_status === 'Confirmed') return 'bg-emerald-50 text-emerald-800';
  return 'bg-blue-50 text-blue-800';
}

function renderCalendar() {
  const box = document.getElementById('home-tab-calendar');
  if (!calState.month) calState.month = localDateStr().slice(0, 7);
  const [y, m] = calState.month.split('-').map(Number);
  const pairs = allStreamPairs();
  const courses = [...new Set(pairs.map(p => p.course))];
  const streams = pairs.filter(p => calState.course === 'ALL' || p.course === calState.course).map(p => p.stream);
  if (calState.stream !== 'ALL' && !streams.includes(calState.stream)) calState.stream = 'ALL';

  const items = calendarItemsByDate();
  const compact = typeof isPhone === 'function' && isPhone();
  // On phones, open today's list by default when looking at the current month.
  if (compact && !calState.selected && calState.month === localDateStr().slice(0, 7)) calState.selected = localDateStr();
  const dotColour = it => it.kind === 'key' ? 'bg-purple-500'
    : it.s.confirmation_status === 'Cancelled' ? 'bg-slate-300'
    : it.s.confirmation_status === 'Postponed' ? 'bg-orange-500'
    : (it.s.is_tbc || isTbcStatus(it.s.confirmation_status)) ? 'bg-amber-400'
    : it.s.confirmation_status === 'Preponed' ? 'bg-teal-500'
    : it.s.confirmation_status === 'Confirmed' ? 'bg-emerald-500' : 'bg-blue-500';
  const first = new Date(y, m - 1, 1);
  const start = new Date(first); start.setDate(1 - ((first.getDay() + 6) % 7));
  const today = localDateStr();
  let cells = '';
  for (let i = 0; i < 42; i++) {
    const dt = new Date(start); dt.setDate(start.getDate() + i);
    const iso = localDateStr(dt);
    const inMonth = dt.getMonth() === m - 1;
    if (i >= 28 && i % 7 === 0 && !inMonth) break;   // stop once a whole week is in the next month
    const list = items[iso] || [];
    const shown = compact
      ? (list.length ? `<div class="flex flex-wrap gap-0.5">${list.slice(0, 6).map(it => `<span class="w-1.5 h-1.5 rounded-full ${dotColour(it)}"></span>`).join('')}</div>${list.length > 1 ? `<div class="text-[10px] text-slate-500 leading-none">${list.length}</div>` : ''}` : '')
      : list.slice(0, 3).map(it => it.kind === 'key'
      ? `<div class="truncate rounded px-1.5 py-0.5 text-[11px] font-semibold bg-purple-100 text-purple-800" title="${esc(it.k.label)} — ${esc(it.k.course)} / ${esc(it.k.stream)}${it.k.batch_id ? ' — ' + esc(keyDateBatchFull(it.k)) : ' — all batches'}">📌 ${esc(it.k.label)} · ${esc(it.k.batch_id ? keyDateBatchName(it.k) : it.k.stream)}</div>`
      : `<div class="truncate rounded px-1.5 py-0.5 text-[11px] ${sessionColour(it.s)}" title="${esc(it.s.session_name)} — ${esc(it.b.batch_name || '')} — Mentor: ${esc(it.mentors)}">${esc(String(it.s.start_time).slice(0, 5))}${it.s.timezone !== 'IST' ? ' ' + esc(it.s.timezone) : ''} ${esc(it.s.session_name || it.s.session_no || '')} · ${esc(it.b.batch_name || '')}</div>`).join('');
    const more = !compact && list.length > 3 ? `<div class="text-[11px] text-slate-500 px-1">+${list.length - 3} more</div>` : '';
    cells += `
      <button type="button" onclick="calSelectDay('${iso}')" class="${compact ? 'cal-compact-cell' : ''} flex flex-col justify-start items-stretch text-left min-h-[104px] p-1.5 border-t border-l border-slate-200 space-y-1
        ${inMonth ? 'bg-white' : 'bg-slate-50 text-slate-400'} ${calState.selected === iso ? 'ring-2 ring-blue-700 ring-inset' : 'hover:bg-blue-50/40'}">
        <div class="text-xs font-semibold ${iso === today ? 'self-start inline-flex w-6 h-6 items-center justify-center rounded-full bg-blue-900 text-white' : ''}">${dt.getDate()}</div>
        ${shown}${more}
      </button>`;
  }

  const sel = calState.selected;
  const selList = sel ? (items[sel] || []) : [];
  const detail = sel ? `
    <div class="bg-white rounded-xl border border-slate-200 shadow-sm p-5">
      <h4 class="font-bold text-slate-900 mb-3">${esc(niceDate(sel))} — ${selList.length} item${selList.length === 1 ? '' : 's'}</h4>
      ${selList.length === 0 ? '<p class="text-sm text-slate-500">Nothing on this day.</p>' : `<div class="space-y-2">${selList.map(it => it.kind === 'key' ? `
        <div class="p-3 rounded-lg border border-purple-200 bg-purple-50 text-sm">
          <b class="text-purple-900">📌 ${esc(it.k.label)}</b> — ${esc(it.k.course)} / ${esc(it.k.stream)} · <b>${it.k.batch_id ? `Batch ID: <span title="${esc(keyDateBatchFull(it.k))}">${esc(keyDateBatchName(it.k))}</span>` : 'All batches of this stream'}</b>
          ${it.k.end_date && it.k.end_date !== it.k.event_date ? `<span class="text-xs text-purple-800">(${esc(niceDate(it.k.event_date))} to ${esc(niceDate(it.k.end_date))})</span>` : ''}
          ${it.k.notes ? `<div class="text-xs text-slate-600 mt-1">${esc(it.k.notes)}</div>` : ''}
        </div>` : `
        <div class="p-3 rounded-lg border border-slate-200 flex flex-wrap items-center justify-between gap-2 text-sm">
          <div>
            <span class="font-mono text-xs font-bold text-blue-800">${esc(String(it.s.start_time).slice(0, 5))}–${esc(String(it.s.end_time).slice(0, 5))} ${esc(it.s.timezone)}</span>
            <span class="ml-2 font-semibold">${esc(it.s.session_name || '(no topic)')}</span> <span class="text-xs text-slate-500">${esc(it.s.session_no || '')}</span>
            <div class="text-xs text-slate-600">Batch: <b>${esc(it.b.batch_name || '-')}</b> · ${esc(it.b.course_name || '')} / ${esc(it.b.stream_name || '')} · Mentor: <b>${esc(it.mentors)}</b></div>
          </div>
          <div class="flex items-center gap-2">
            <span class="text-xs font-semibold px-2 py-0.5 rounded-full ${sessionColour(it.s)}">${esc(it.s.confirmation_status)}</span>
            <button type="button" onclick="calOpenSession('${esc(it.s.batch_id)}','${esc(it.s.id)}')" class="px-3 py-1 rounded-lg bg-blue-900 text-white text-xs font-semibold">Open / Edit</button>
          </div>
        </div>`).join('')}</div>`}
    </div>` : '';

  box.innerHTML = `
    <div class="space-y-4">
      <div class="bg-white rounded-xl border border-slate-200 shadow-sm p-3 md:p-4 flex flex-wrap items-center gap-2 md:gap-3">
        <div class="flex items-center gap-1">
          <button type="button" onclick="calMove(-1)" class="px-3 py-1.5 rounded-lg border border-slate-300 text-sm">‹</button>
          <button type="button" onclick="calMove(0)" class="px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-semibold">Today</button>
          <button type="button" onclick="calMove(1)" class="px-3 py-1.5 rounded-lg border border-slate-300 text-sm">›</button>
        </div>
        <h3 class="text-lg font-bold text-slate-900 md:min-w-[170px]">${MONTHS[m - 1]} ${y}</h3>
        <select onchange="calState.course=this.value; calState.stream='ALL'; renderCalendar()" class="rounded-lg border border-slate-300 px-2 py-1.5 text-xs bg-white">
          <option value="ALL">All courses</option>${courses.map(c => `<option value="${esc(c)}" ${c === calState.course ? 'selected' : ''}>${esc(c)}</option>`).join('')}
        </select>
        <select onchange="calState.stream=this.value; renderCalendar()" class="rounded-lg border border-slate-300 px-2 py-1.5 text-xs bg-white">
          <option value="ALL">All streams</option>${streams.map(s => `<option value="${esc(s)}" ${s === calState.stream ? 'selected' : ''}>${esc(s)}</option>`).join('')}
        </select>
        <input id="cal-mentor" value="${esc(calState.mentor)}" placeholder="Filter by mentor…" oninput="calState.mentor=this.value; clearTimeout(window.__calT); window.__calT=setTimeout(()=>{renderCalendar(); const i=document.getElementById('cal-mentor'); i.focus(); i.setSelectionRange(i.value.length,i.value.length);},300)" class="rounded-lg border border-slate-300 px-2 py-1.5 text-xs w-44" />
        <label class="text-xs flex items-center gap-1"><input type="checkbox" ${calState.showSessions ? 'checked' : ''} onchange="calState.showSessions=this.checked; renderCalendar()"> Sessions</label>
        <label class="text-xs flex items-center gap-1"><input type="checkbox" ${calState.showKeyDates ? 'checked' : ''} onchange="calState.showKeyDates=this.checked; renderCalendar()"> Key dates</label>
        <label class="text-xs flex items-center gap-1"><input type="checkbox" ${calState.showCancelled ? 'checked' : ''} onchange="calState.showCancelled=this.checked; renderCalendar()"> Show cancelled</label>
      </div>
      <div class="flex flex-wrap gap-3 text-[11px] text-slate-600">
        <span class="px-2 py-0.5 rounded bg-emerald-50 text-emerald-800">Confirmed</span>
        <span class="px-2 py-0.5 rounded bg-amber-50 text-amber-800">TBC</span>
        <span class="px-2 py-0.5 rounded bg-teal-50 text-teal-800">Preponed</span>
        <span class="px-2 py-0.5 rounded bg-orange-50 text-orange-800">Postponed</span>
        <span class="px-2 py-0.5 rounded bg-slate-100 text-slate-500 line-through">Cancelled</span>
        <span class="px-2 py-0.5 rounded bg-purple-100 text-purple-800">📌 Key date</span>
        <span>Times are IST unless marked GMT / PST.</span>
        <span>Click a day to see everything on it.</span>
      </div>
      <div class="bg-white rounded-xl border-r border-b border-slate-200 shadow-sm overflow-hidden">
        <div class="grid grid-cols-7 bg-slate-100 text-xs font-semibold text-slate-600">${WEEKDAYS.map(d => `<div class="px-1 md:px-2 py-2 border-l border-slate-200 text-center md:text-left">${compact ? d.slice(0, 1) : d}</div>`).join('')}</div>
        <div class="grid grid-cols-7">${cells}</div>
      </div>
      ${detail}
    </div>`;
}

function calMove(step) {
  if (step === 0) { calState.month = localDateStr().slice(0, 7); calState.selected = localDateStr(); }
  else {
    const [y, m] = calState.month.split('-').map(Number);
    const d = new Date(y, m - 1 + step, 1);
    calState.month = localDateStr(d).slice(0, 7);
  }
  renderCalendar();
}
function calSelectDay(iso) { calState.selected = calState.selected === iso ? null : iso; renderCalendar(); }
async function calOpenSession(batchId, sessionId) {
  await openBatchWorkspace(batchId);
  startEditSession(sessionId);
}

// ==================== 2. MENTOR ASSIGNMENT REPORT ====================
const repState = { preset: 'next30', from: null, to: null, course: 'ALL', stream: '', gap: 30, perDay: 3, weekHours: '', view: 'all', search: '' };
// Streams of a course, from the mentors mapped to it (for the report's Stream filter).
function repStreamsOf(course) {
  if (!course || course === 'ALL') return [];
  const set = new Set();
  allMentorsCache.forEach(m => { const cs = extractMentorCourseStream(m); if (cs.course === course && cs.stream && cs.stream !== '-') set.add(cs.stream); });
  return [...set].sort((a, b) => a.localeCompare(b));
}

function reportRange() {
  const today = localDateStr();
  const mon = mondayOf(today);
  const now = new Date();
  switch (repState.preset) {
    case 'thisweek': return [mon, addDays(mon, 6)];
    case 'nextweek': return [addDays(mon, 7), addDays(mon, 13)];
    case 'thismonth': return [localDateStr(new Date(now.getFullYear(), now.getMonth(), 1)), localDateStr(new Date(now.getFullYear(), now.getMonth() + 1, 0))];
    case 'nextmonth': return [localDateStr(new Date(now.getFullYear(), now.getMonth() + 1, 1)), localDateStr(new Date(now.getFullYear(), now.getMonth() + 2, 0))];
    case 'custom': return [repState.from || today, repState.to || addDays(today, 29)];
    default: return [today, addDays(today, 29)];
  }
}

function buildMentorReport() {
  const [from, to] = reportRange();
  // One entry per doctor (a doctor can have several course/stream rows).
  const doctors = new Map();
  allMentorsCache.forEach(m => {
    const k = docKey(m.name);
    if (!doctors.has(k)) doctors.set(k, { key: k, name: m.name, ids: new Set(), courses: new Set(), streams: new Set(), active: false, cap: 0, code: m.mentor_code, designation: m.designation, status: m.status });
    const d = doctors.get(k);
    d.ids.add(m.id);
    const cs = extractMentorCourseStream(m);
    if (cs.course && cs.course !== '-') d.courses.add(cs.course);
    if (cs.stream && cs.stream !== '-') d.streams.add(`${cs.course} / ${cs.stream}`);
    if (m.is_active) { d.active = true; d.status = 'Active'; }
    d.cap = Math.max(d.cap, Number(m.weekly_max_hours || 15));
  });
  const idToDoc = new Map();
  doctors.forEach(d => d.ids.forEach(id => idToDoc.set(id, d.key)));

  const inRange = allSessionsCache.filter(s => isLiveAssigned(s) && s.session_date >= from && s.session_date <= to);
  const perDoc = new Map();
  inRange.forEach(s => {
    const keys = new Set(s.mentor_ids.map(id => idToDoc.get(id)).filter(Boolean));
    keys.forEach(k => { (perDoc.get(k) || perDoc.set(k, []).get(k)).push(s); });
  });

  const gap = Math.max(0, Number(repState.gap) || 0);
  const perDayLimit = Math.max(1, Number(repState.perDay) || 3);
  const rows = [];
  doctors.forEach(d => {
    if (repState.course !== 'ALL' && !d.courses.has(repState.course)) return;
    if (repState.course !== 'ALL' && repState.stream && !d.streams.has(`${repState.course} / ${repState.stream}`)) return;
    const list = (perDoc.get(d.key) || []).map(s => {
      const [a, b] = sessionUtcRange(s.session_date, s.start_time, s.end_time, s.timezone);
      return { s, a, b, batch: batchById(s.batch_id) || {} };
    }).sort((x, y) => x.a - y.a);

    const hours = list.reduce((t, x) => t + (x.b - x.a) / 60, 0);
    // Back-to-back: next session starts within `gap` minutes of the previous one ending.
    const b2b = [], overlaps = [];           // text, for the table and CSV
    const b2bPairs = [], overlapPairs = [];  // the actual sessions, for the details panel
    for (let i = 1; i < list.length; i++) {
      const prev = list[i - 1], cur = list[i];
      const between = cur.a - prev.b;
      const label = `${niceDate(cur.s.session_date)}: ${sessionShort(prev.s, prev.batch)} → ${sessionShort(cur.s, cur.batch)}`;
      if (between < 0) { overlaps.push(label); overlapPairs.push({ prev, cur, gap: between }); }
      else if (between <= gap) { b2b.push(`${label}, ${between} min gap`); b2bPairs.push({ prev, cur, gap: between }); }
    }
    const byDay = {}, byWeek = {};
    list.forEach(x => {
      byDay[x.s.session_date] = (byDay[x.s.session_date] || 0) + 1;
      const w = mondayOf(x.s.session_date);
      byWeek[w] = (byWeek[w] || 0) + (x.b - x.a) / 60;
    });
    const cap = repState.weekHours ? Number(repState.weekHours) : d.cap;
    const busyDays = Object.entries(byDay).filter(([, n]) => n >= perDayLimit);
    const heavyWeeks = Object.entries(byWeek).filter(([, h]) => h > cap);
    const maxDay = Math.max(0, ...Object.values(byDay));
    const maxWeek = Math.max(0, ...Object.values(byWeek));
    const flags = [];
    if (overlaps.length) flags.push('Double-booked');
    if (b2b.length) flags.push('Back-to-back');
    if (busyDays.length || heavyWeeks.length) flags.push('Overloaded');
    if (!list.length && d.active) flags.push('No sessions');
    rows.push({
      d, list, hours, b2b, overlaps, b2bPairs, overlapPairs, busyDays, heavyWeeks, maxDay, maxWeek, cap, flags,
      overloaded: !!(busyDays.length || heavyWeeks.length),
      idle: !list.length && d.active
    });
  });
  rows.sort((a, b) => b.hours - a.hours || a.d.name.localeCompare(b.d.name));
  return { from, to, rows, gap, perDayLimit };
}

function renderMentorReport() {
  const box = document.getElementById('home-tab-report');
  const rep = buildMentorReport();
  const withSes = rep.rows.filter(r => r.list.length);
  const counts = {
    all: rep.rows.length,
    busy: withSes.length,
    b2b: rep.rows.filter(r => r.b2b.length).length,
    overloaded: rep.rows.filter(r => r.overloaded || r.overlaps.length).length,
    idle: rep.rows.filter(r => r.idle).length
  };
  const q = repState.search.trim().toLowerCase();
  let view = rep.rows;
  if (repState.view === 'busy') view = withSes;
  if (repState.view === 'b2b') view = rep.rows.filter(r => r.b2b.length);
  if (repState.view === 'overloaded') view = rep.rows.filter(r => r.overloaded || r.overlaps.length);
  if (repState.view === 'idle') view = rep.rows.filter(r => r.idle);
  if (q) view = view.filter(r => r.d.name.toLowerCase().includes(q) || [...r.d.streams].join(' ').toLowerCase().includes(q));
  window.__reportView = view;

  const courses = [...new Set(allMentorsCache.map(m => extractMentorCourseStream(m).course).filter(c => c && c !== '-'))].sort();
  const card = (key, label, n, cls, hint) => `
    <button type="button" onclick="repState.view='${key}'; renderMentorReport()" class="text-left p-4 rounded-xl border shadow-sm ${cls} ${repState.view === key ? 'ring-2 ring-blue-800' : ''}">
      <span class="text-xs font-semibold uppercase">${label}</span>
      <p class="text-3xl font-bold mt-1">${n}</p>
      <p class="text-[11px] mt-1 opacity-80">${hint}</p>
    </button>`;
  const flagChip = f => ({
    'Double-booked': 'bg-red-600 text-white', 'Back-to-back': 'bg-orange-100 text-orange-800',
    'Overloaded': 'bg-red-100 text-red-800', 'No sessions': 'bg-slate-200 text-slate-700'
  }[f] || 'bg-slate-100');

  box.innerHTML = `
    <div class="space-y-4">
      <div class="bg-white rounded-xl border border-slate-200 shadow-sm p-4 space-y-3">
        <div class="flex flex-wrap items-end gap-3">
          <div>
            <label class="block text-[11px] font-semibold text-slate-600 mb-1">Period</label>
            <select onchange="repState.preset=this.value; renderMentorReport()" class="rounded-lg border border-slate-300 px-2 py-1.5 text-xs bg-white">
              ${[['thisweek', 'This week'], ['nextweek', 'Next week'], ['thismonth', 'This month'], ['nextmonth', 'Next month'], ['next30', 'Next 30 days'], ['custom', 'Custom dates']]
                .map(([v, l]) => `<option value="${v}" ${repState.preset === v ? 'selected' : ''}>${l}</option>`).join('')}
            </select>
          </div>
          ${repState.preset === 'custom' ? `
          <div><label class="block text-[11px] font-semibold text-slate-600 mb-1">From</label>
            <input type="date" value="${rep.from}" onchange="repState.from=this.value; renderMentorReport()" class="rounded-lg border border-slate-300 px-2 py-1 text-xs" /></div>
          <div><label class="block text-[11px] font-semibold text-slate-600 mb-1">To</label>
            <input type="date" value="${rep.to}" onchange="repState.to=this.value; renderMentorReport()" class="rounded-lg border border-slate-300 px-2 py-1 text-xs" /></div>` : ''}
          <div>
            <label class="block text-[11px] font-semibold text-slate-600 mb-1">Course</label>
            <select onchange="repState.course=this.value; repState.stream=''; renderMentorReport()" class="rounded-lg border border-slate-300 px-2 py-1.5 text-xs bg-white">
              <option value="ALL">All courses</option>${courses.map(c => `<option value="${esc(c)}" ${c === repState.course ? 'selected' : ''}>${esc(c)}</option>`).join('')}
            </select>
          </div>
          <div>
            <label class="block text-[11px] font-semibold text-slate-600 mb-1">Stream</label>
            <select onchange="repState.stream=this.value; renderMentorReport()" ${repState.course === 'ALL' ? 'disabled title="Choose a course first"' : ''} class="rounded-lg border border-slate-300 px-2 py-1.5 text-xs bg-white disabled:opacity-60 max-w-[220px]">
              <option value="">${repState.course === 'ALL' ? 'Choose a course first' : 'All streams'}</option>${repStreamsOf(repState.course).map(st => `<option value="${esc(st)}" ${st === repState.stream ? 'selected' : ''}>${esc(st)}</option>`).join('')}
            </select>
          </div>
          <div>
            <label class="block text-[11px] font-semibold text-slate-600 mb-1" title="Two sessions count as back-to-back when the second starts within this many minutes of the first ending.">Back-to-back gap (min)</label>
            <input type="number" min="0" max="240" value="${esc(repState.gap)}" onchange="repState.gap=this.value; renderMentorReport()" class="w-24 rounded-lg border border-slate-300 px-2 py-1 text-xs" />
          </div>
          <div>
            <label class="block text-[11px] font-semibold text-slate-600 mb-1" title="A day with this many sessions or more counts as overloaded.">Overloaded at (sessions/day)</label>
            <input type="number" min="1" max="20" value="${esc(repState.perDay)}" onchange="repState.perDay=this.value; renderMentorReport()" class="w-24 rounded-lg border border-slate-300 px-2 py-1 text-xs" />
          </div>
          <div>
            <label class="block text-[11px] font-semibold text-slate-600 mb-1" title="Leave empty to use each mentor's own weekly limit (default 15 hours).">Weekly hours limit</label>
            <input type="number" min="1" max="80" placeholder="Mentor's own (15)" value="${esc(repState.weekHours)}" onchange="repState.weekHours=this.value; renderMentorReport()" class="w-32 rounded-lg border border-slate-300 px-2 py-1 text-xs" />
          </div>
${can('mentor_report', 'export') ? `<button type="button" onclick="exportMentorReport()" class="ml-auto px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold">Download CSV</button>` : ''}
        </div>
        <p class="text-xs text-slate-500">Showing <b>${esc(niceDate(rep.from))}</b> to <b>${esc(niceDate(rep.to))}</b>. Course and stream choose the mentors mapped to them; each mentor's hours still count every session they have, across all courses. Cancelled sessions and sessions marked TBC are left out. Times in different timezones are compared correctly.</p>
      </div>

      <div class="grid grid-cols-2 lg:grid-cols-5 gap-3">
        ${card('all', 'All mentors', counts.all, 'bg-white border-slate-200 text-slate-900', 'Doctors in the mentor list')}
        ${card('busy', 'With sessions', counts.busy, 'bg-blue-50 border-blue-200 text-blue-950', 'At least one session in the period')}
        ${card('b2b', 'Back-to-back', counts.b2b, 'bg-orange-50 border-orange-200 text-orange-900', `Next class within ${rep.gap} min`)}
        ${card('overloaded', 'Overloaded', counts.overloaded, 'bg-red-50 border-red-200 text-red-900', `${rep.perDayLimit}+ sessions in a day, over the weekly hours limit, or double-booked`)}
        ${card('idle', 'No sessions', counts.idle, 'bg-slate-50 border-slate-200 text-slate-800', 'Active mentors with nothing booked')}
      </div>

      <div class="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
        <div class="p-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 bg-slate-50">
          <span class="text-sm font-bold text-slate-800">${{ all: 'All mentors', busy: 'Mentors with sessions', b2b: 'Mentors with back-to-back sessions', overloaded: 'Overloaded mentors', idle: 'Active mentors with no sessions' }[repState.view]} (${view.length})</span>
          <input id="rep-search" value="${esc(repState.search)}" placeholder="Search mentor or stream…" oninput="repState.search=this.value; clearTimeout(window.__repT); window.__repT=setTimeout(()=>{renderMentorReport(); const i=document.getElementById('rep-search'); i.focus(); i.setSelectionRange(i.value.length,i.value.length);},300)" class="rounded-lg border border-slate-300 px-2 py-1 text-xs w-56" />
        </div>
        <div class="overflow-x-auto">
          <table class="w-full text-left text-sm border-collapse">
            <thead><tr class="bg-slate-100 text-slate-700 text-xs uppercase">
              <th class="py-2.5 px-3">Mentor</th><th class="py-2.5 px-3">Sessions</th>
              <th class="py-2.5 px-3">Hours</th><th class="py-2.5 px-3">Busiest week</th><th class="py-2.5 px-3">Busiest day</th>
              <th class="py-2.5 px-3">Flags</th><th class="py-2.5 px-3">Details</th>
            </tr></thead>
            <tbody class="divide-y divide-slate-200">
              ${view.length === 0 ? `<tr><td colspan="7" class="py-8 text-center text-slate-500">No mentors in this list for the chosen period.</td></tr>` : view.map((r, idx) => `
              <tr class="align-top hover:bg-slate-50">
                <td class="py-2.5 px-3"><div class="font-semibold text-slate-900">${esc(r.d.name)}</div><div class="text-[11px] text-slate-500">${esc(r.d.code || '')} ${r.d.designation ? '· ' + esc(r.d.designation) : ''} ${r.d.active ? '' : '· <b>Inactive</b>'}</div></td>
                <td class="py-2.5 px-3 font-semibold">${r.list.length ? `<button type="button" onclick="openMentorSessions(${idx}, 'all')" class="text-blue-800 underline decoration-dotted underline-offset-2 hover:text-blue-600" title="See all sessions">${r.list.length}</button>` : '0'}</td>
                <td class="py-2.5 px-3">${r.hours.toFixed(1)}</td>
                <td class="py-2.5 px-3 ${r.maxWeek > r.cap ? 'text-red-700 font-semibold' : ''}">${r.maxWeek.toFixed(1)} / ${r.cap} hrs</td>
                <td class="py-2.5 px-3 ${r.maxDay >= rep.perDayLimit ? 'text-red-700 font-semibold' : ''}">${r.maxDay} session${r.maxDay === 1 ? '' : 's'}</td>
                <td class="py-2.5 px-3">${r.flags.map(f => f === 'No sessions'
                  ? `<span class="inline-block mb-1 mr-1 text-[11px] font-semibold px-2 py-0.5 rounded-full ${flagChip(f)}">${f}</span>`
                  : `<button type="button" onclick="openMentorSessions(${idx}, '${{ 'Back-to-back': 'b2b', 'Double-booked': 'overlap', 'Overloaded': 'busy' }[f]}')" title="Click to see the sessions" class="inline-block mb-1 mr-1 text-[11px] font-semibold px-2 py-0.5 rounded-full ${flagChip(f)} hover:ring-2 hover:ring-offset-1 hover:ring-blue-300 cursor-pointer">${f} ›</button>`).join('') || '<span class="text-xs text-emerald-700">OK</span>'}</td>
                <td class="py-2.5 px-3 text-[11px] text-slate-600 max-w-[420px]">
                  ${r.overlaps.slice(0, 2).map(t => `<button type="button" onclick="openMentorSessions(${idx}, 'overlap')" class="block text-left text-red-700 hover:underline">⚠ Overlap: ${esc(t)}</button>`).join('')}
                  ${r.b2b.slice(0, 2).map(t => `<button type="button" onclick="openMentorSessions(${idx}, 'b2b')" class="block text-left hover:underline hover:text-blue-800">↔ ${esc(t)}</button>`).join('')}
                  ${r.busyDays.slice(0, 2).map(([d, n]) => `<button type="button" onclick="openMentorSessions(${idx}, 'busy')" class="block text-left hover:underline hover:text-blue-800">📅 ${esc(niceDate(d))}: ${n} sessions</button>`).join('')}
                  ${r.heavyWeeks.slice(0, 2).map(([w, h]) => `<button type="button" onclick="openMentorSessions(${idx}, 'busy')" class="block text-left hover:underline hover:text-blue-800">🗓 Week of ${esc(niceDate(w))}: ${h.toFixed(1)} hrs</button>`).join('')}
                  ${(r.overlaps.length > 2 || r.b2b.length > 2 || r.busyDays.length > 2 || r.heavyWeeks.length > 2) ? `<button type="button" onclick="openMentorSessions(${idx}, 'all')" class="block text-left font-semibold text-blue-800 hover:underline">See all details ›</button>` : ''}
                </td>
              </tr>`).join('')}
            </tbody>
          </table>
        </div>
      </div>
    </div>`;
}

function sessionMiniCard(x, extraClass = '') {
  const s = x.s, b = x.batch || batchById(s.batch_id) || {};
  return `
    <div class="flex-1 min-w-0 rounded-lg border bg-white p-3 ${extraClass}">
      <div class="flex items-start justify-between gap-2">
        <div class="font-mono text-xs font-bold text-blue-800">${esc(niceDate(s.session_date))} · ${esc(String(s.start_time).slice(0, 5))}–${esc(String(s.end_time).slice(0, 5))} ${esc(s.timezone)}</div>
        <span class="shrink-0 text-[10px] font-semibold px-2 py-0.5 rounded-full ${sessionColour(s)}">${esc(s.confirmation_status)}</span>
      </div>
      <div class="mt-1 font-semibold text-slate-900">${esc(s.session_name || '(no topic)')}</div>
      <div class="text-xs text-slate-600">${esc(s.session_no || '')}${b.batch_name ? ` · Batch: <b>${esc(b.batch_name)}</b>` : ''}</div>
      <div class="text-[11px] text-slate-500">${esc(b.course_name || '')}${b.stream_name ? ' / ' + esc(b.stream_name) : ''}</div>
      <button type="button" onclick="closeMentorSessions(); calOpenSession('${esc(s.batch_id)}','${esc(s.id)}')" class="mt-2 px-2.5 py-1 rounded-md bg-blue-900 hover:bg-blue-800 text-white text-[11px] font-semibold">Open / Edit</button>
    </div>`;
}

function pairBlock(p, kind) {
  const isOverlap = kind === 'overlap';
  const mid = isOverlap
    ? `<span class="text-[11px] font-bold px-2 py-1 rounded-full bg-red-600 text-white whitespace-nowrap">Overlap ${-p.gap} min</span>`
    : `<span class="text-[11px] font-bold px-2 py-1 rounded-full bg-orange-100 text-orange-800 whitespace-nowrap">${p.gap === 0 ? 'No gap' : p.gap + ' min gap'}</span>`;
  return `
    <div class="flex flex-col md:flex-row md:items-center gap-2 p-2 rounded-xl ${isOverlap ? 'bg-red-50' : 'bg-orange-50'}">
      ${sessionMiniCard(p.prev)}
      <div class="flex md:flex-col items-center justify-center gap-1 text-slate-500"><span class="md:hidden">↓</span><span class="hidden md:inline">→</span>${mid}</div>
      ${sessionMiniCard(p.cur)}
    </div>`;
}

function openMentorSessions(idx, focus) {
  const r = (window.__reportView || [])[idx];
  if (!r) return;
  const [from, to] = reportRange();
  const byDay = {};
  r.list.forEach(x => { (byDay[x.s.session_date] = byDay[x.s.session_date] || []).push(x); });
  const busySet = new Set(r.busyDays.map(([d]) => d));
  const inPair = new Set([...r.b2bPairs, ...r.overlapPairs].flatMap(p => [p.prev.s.id, p.cur.s.id]));
  const section = (id, title, body, cls = '') => `
    <section id="ms-${id}" class="scroll-mt-24">
      <h4 class="text-sm font-bold mb-2 ${cls}">${title}</h4>
      ${body}
    </section>`;

  const parts = [];
  if (r.overlapPairs.length) parts.push(section('overlap', `⚠ Double-booked — ${r.overlapPairs.length} overlap${r.overlapPairs.length === 1 ? '' : 's'}`,
    `<div class="space-y-3">${r.overlapPairs.map(p => pairBlock(p, 'overlap')).join('')}</div>`, 'text-red-700'));
  if (r.b2bPairs.length) parts.push(section('b2b', `↔ Back-to-back — ${r.b2bPairs.length} pair${r.b2bPairs.length === 1 ? '' : 's'} (next class within ${Number(repState.gap) || 0} min)`,
    `<div class="space-y-3">${r.b2bPairs.map(p => pairBlock(p, 'b2b')).join('')}</div>`, 'text-orange-800'));
  if (r.busyDays.length || r.heavyWeeks.length) parts.push(section('busy', '📅 Overloaded days and weeks',
    `<div class="space-y-3">
      ${r.busyDays.map(([d, n]) => `
        <div class="p-2 rounded-xl bg-red-50">
          <div class="text-xs font-bold text-red-800 mb-2">${esc(niceDate(d))} — ${n} sessions in one day</div>
          <div class="grid md:grid-cols-2 gap-2">${(byDay[d] || []).map(x => sessionMiniCard(x)).join('')}</div>
        </div>`).join('')}
      ${r.heavyWeeks.map(([w, h]) => `<div class="p-3 rounded-xl bg-red-50 text-xs font-semibold text-red-800">🗓 Week of ${esc(niceDate(w))}: ${h.toFixed(1)} hours (limit ${r.cap})</div>`).join('')}
    </div>`, 'text-red-800'));
  parts.push(section('all', `All sessions in the period (${r.list.length})`,
    `<div class="space-y-2">${Object.keys(byDay).sort().map(d => `
      <div>
        <div class="text-[11px] font-bold uppercase text-slate-500 mb-1">${esc(niceDate(d))}${busySet.has(d) ? ' · <span class="text-red-700">overloaded day</span>' : ''}</div>
        <div class="grid md:grid-cols-2 gap-2">${byDay[d].map(x => sessionMiniCard(x, inPair.has(x.s.id) ? 'border-orange-300' : 'border-slate-200')).join('')}</div>
      </div>`).join('') || '<p class="text-sm text-slate-500">No sessions.</p>'}</div>`));

  let modal = document.getElementById('mentor-sessions-modal');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'mentor-sessions-modal';
    modal.className = 'fixed inset-0 z-50 bg-black/50 flex items-end md:items-center justify-center md:p-4';
    modal.addEventListener('click', e => { if (e.target === modal) closeMentorSessions(); });
    document.body.appendChild(modal);
  }
  modal.innerHTML = `
    <div class="bg-slate-50 w-full md:max-w-4xl max-h-[92vh] md:max-h-[88vh] overflow-y-auto rounded-t-2xl md:rounded-2xl shadow-xl">
      <div class="sticky top-0 z-10 bg-white border-b border-slate-200 px-4 md:px-5 py-3 flex items-start justify-between gap-3">
        <div class="min-w-0">
          <h3 class="font-bold text-slate-900 truncate">${esc(r.d.name)}</h3>
          <p class="text-xs text-slate-500">${esc(niceDate(from))} to ${esc(niceDate(to))} · ${r.list.length} session${r.list.length === 1 ? '' : 's'} · ${r.hours.toFixed(1)} hrs</p>
        </div>
        <button type="button" onclick="closeMentorSessions()" class="shrink-0 w-9 h-9 rounded-lg border border-slate-300 text-slate-600 font-bold" aria-label="Close">✕</button>
      </div>
      <div class="p-4 md:p-5 space-y-6">${parts.join('')}</div>
    </div>`;
  modal.classList.remove('hidden');
  document.body.style.overflow = 'hidden';
  const target = document.getElementById('ms-' + focus);
  if (target && focus !== 'all') setTimeout(() => target.scrollIntoView({ block: 'start' }), 30);
}

function closeMentorSessions() {
  const modal = document.getElementById('mentor-sessions-modal');
  if (modal) modal.classList.add('hidden');
  document.body.style.overflow = '';
}
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeMentorSessions(); });

function exportMentorReport() {
  if (!can('mentor_report', 'export')) return;
  const rep = buildMentorReport();
  const view = window.__reportView || rep.rows;
  const rows = [['Mentor', 'Code', 'Designation', 'Active', 'Courses / Streams', 'Sessions', 'Hours', 'Busiest week (hrs)', 'Weekly limit (hrs)', 'Busiest day (sessions)', 'Flags', 'Back-to-back details', 'Overlaps', 'Busy days', 'Heavy weeks']];
  view.forEach(r => rows.push([
    r.d.name, r.d.code || '', r.d.designation || '', r.d.active ? 'Yes' : 'No', [...r.d.streams].join('; '),
    r.list.length, r.hours.toFixed(1), r.maxWeek.toFixed(1), r.cap, r.maxDay, r.flags.join('; '),
    r.b2b.join('; '), r.overlaps.join('; '),
    r.busyDays.map(([d, n]) => `${niceDate(d)} (${n})`).join('; '),
    r.heavyWeeks.map(([w, h]) => `week of ${niceDate(w)} (${h.toFixed(1)} hrs)`).join('; ')
  ]));
  downloadCsv(`mentor-assignment-report_${rep.from}_to_${rep.to}_${repState.view}.csv`, rows);
}

// ==================== 3. STREAMS, OWNERS & KEY DATES ====================
const strState = { search: '', kdCourse: '', kdStream: '', kdBatch: '', showPast: false, msg: '' };

function ownerFor(course, stream) { return streamOwnersCache.find(o => o.course === course && o.stream === stream) || {}; }

function streamBatchCounts(course, stream) {
  const c = { Active: 0, Upcoming: 0, Completed: 0 };
  allBatchesCache.filter(b => b.course_name === course && b.stream_name === stream).forEach(b => { c[batchStatus(b)] = (c[batchStatus(b)] || 0) + 1; });
  return c;
}

// A person's batches: batches in streams they are mapped to, plus batches where they are
// recorded as the batch's coordinator or team lead.
function personBatchCounts(userId) {
  const mine = new Set();
  allBatchesCache.forEach(b => {
    const o = ownerFor(b.course_name, b.stream_name);
    if (o.coordinator_id === userId || o.team_lead_id === userId || b.coordinator_id === userId || b.team_lead_id === userId) mine.add(b);
  });
  const c = { Active: 0, Upcoming: 0, Completed: 0 };
  mine.forEach(b => { c[batchStatus(b)] = (c[batchStatus(b)] || 0) + 1; });
  return c;
}

function renderStreamsTab() {
  const box = document.getElementById('home-tab-streams');
  const pairs = allStreamPairs();
  const manage = canManage();
  const q = strState.search.trim().toLowerCase();
  const shown = pairs.filter(p => !q || `${p.course} ${p.stream}`.toLowerCase().includes(q) ||
    [ownerFor(p.course, p.stream).coordinator_id, ownerFor(p.course, p.stream).team_lead_id].map(staffName).join(' ').toLowerCase().includes(q));
  const activeStaff = staffCache.filter(u => u.is_active);
  const coordOpts = activeStaff;
  const tlOpts = activeStaff.filter(u => ['TeamLead', 'SuperAdmin'].includes(u.role));
  const opt = (list, cur) => `<option value="">— Not set —</option>` + list.map(u => `<option value="${esc(u.user_id)}" ${u.user_id === cur ? 'selected' : ''}>${esc(u.full_name)} (${esc(u.user_id)})</option>`).join('')
    + (cur && !list.some(u => u.user_id === cur) ? `<option value="${esc(cur)}" selected>${esc(staffName(cur))}</option>` : '');
  const today = localDateStr();
  const nextKey = (c, s) => keyDatesCache.filter(k => k.course === c && k.stream === s && (k.end_date || k.event_date) >= today)[0];

  // People summary: every coordinator / team lead who owns a stream or a batch.
  const people = new Set();
  streamOwnersCache.forEach(o => { if (o.coordinator_id) people.add(o.coordinator_id); if (o.team_lead_id) people.add(o.team_lead_id); });
  allBatchesCache.forEach(b => { if (b.coordinator_id) people.add(b.coordinator_id); if (b.team_lead_id) people.add(b.team_lead_id); });
  const peopleRows = [...people].map(id => {
    const u = staffCache.find(x => x.user_id === id) || { user_id: id, full_name: id, role: '-' };
    const streamsOwned = streamOwnersCache.filter(o => o.coordinator_id === id || o.team_lead_id === id)
      .map(o => `${o.stream}${o.coordinator_id === id && o.team_lead_id === id ? '' : o.coordinator_id === id ? ' (Coord.)' : ' (TL)'}`);
    return { u, streamsOwned, c: personBatchCounts(id) };
  }).sort((a, b) => (b.c.Active + b.c.Upcoming) - (a.c.Active + a.c.Upcoming) || a.u.full_name.localeCompare(b.u.full_name));

  // Key dates list.
  const kdAll = keyDatesCache.filter(k => strState.showPast || (k.end_date || k.event_date) >= today);

  box.innerHTML = `
    <div class="space-y-6">
      ${strState.msg ? `<div class="p-3 rounded-lg text-sm ${strState.msg.startsWith('Error') ? 'bg-red-50 text-red-700 border border-red-200' : 'bg-emerald-50 text-emerald-800 border border-emerald-200'}">${esc(strState.msg)}</div>` : ''}

      <!-- People summary -->
      <div class="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
        <div class="px-4 py-3 border-b border-slate-200 bg-slate-50">
          <h3 class="font-bold text-slate-900">Coordinators &amp; Team Leads — batch load</h3>
          <p class="text-xs text-slate-500">Counts batches in the streams each person is mapped to below, plus batches where they are recorded on the batch itself. Status comes from the batch start/end dates: before start = Upcoming, between = Active, after end = Completed.</p>
        </div>
        <div class="overflow-x-auto">
          <table class="w-full text-left text-sm">
            <thead><tr class="bg-slate-100 text-xs uppercase text-slate-700">
              <th class="py-2.5 px-3">Name</th><th class="py-2.5 px-3">Role</th><th class="py-2.5 px-3">Streams owned</th>
              <th class="py-2.5 px-3">Active batches</th><th class="py-2.5 px-3">Upcoming batches</th><th class="py-2.5 px-3">Completed</th>
            </tr></thead>
            <tbody class="divide-y divide-slate-200">
              ${peopleRows.length === 0 ? `<tr><td colspan="6" class="py-6 text-center text-slate-500">No one is mapped yet. ${manage ? 'Choose a coordinator and team lead for a stream below.' : ''}</td></tr>` : peopleRows.map(r => `
              <tr class="align-top">
                <td class="py-2.5 px-3 font-semibold">${esc(r.u.full_name)} <span class="text-[11px] font-mono text-blue-800">(${esc(r.u.user_id)})</span></td>
                <td class="py-2.5 px-3 text-xs">${esc(roleLabel(r.u.role))}</td>
                <td class="py-2.5 px-3 text-xs text-slate-600 max-w-[360px]">${esc(r.streamsOwned.join(', ') || '—')}</td>
                <td class="py-2.5 px-3 font-bold text-emerald-700">${r.c.Active}</td>
                <td class="py-2.5 px-3 font-bold text-blue-800">${r.c.Upcoming}</td>
                <td class="py-2.5 px-3 text-slate-500">${r.c.Completed}</td>
              </tr>`).join('')}
            </tbody>
          </table>
        </div>
      </div>

      <!-- Stream owners -->
      <div class="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
        <div class="px-4 py-3 border-b border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 class="font-bold text-slate-900">Stream owners</h3>
            <p class="text-xs text-slate-500">${manage ? 'Pick a coordinator and team lead for each stream; changes save straight away. New batches in a stream get its team lead automatically.' : 'Only SuperAdmins and Team Leads can change the mapping.'}</p>
          </div>
          <input id="str-search" value="${esc(strState.search)}" placeholder="Search course, stream or person…" oninput="strState.search=this.value; clearTimeout(window.__strT); window.__strT=setTimeout(()=>{renderStreamsTab(); const i=document.getElementById('str-search'); i.focus(); i.setSelectionRange(i.value.length,i.value.length);},300)" class="rounded-lg border border-slate-300 px-2 py-1 text-xs w-64" />
        </div>
        <div class="overflow-x-auto max-h-[520px] overflow-y-auto">
          <table class="w-full text-left text-sm">
            <thead class="sticky top-0"><tr class="bg-slate-100 text-xs uppercase text-slate-700">
              <th class="py-2.5 px-3">Course</th><th class="py-2.5 px-3">Stream</th><th class="py-2.5 px-3">Coordinator</th><th class="py-2.5 px-3">Team Lead</th>
              <th class="py-2.5 px-3">Active</th><th class="py-2.5 px-3">Upcoming</th><th class="py-2.5 px-3">Next key date</th>
            </tr></thead>
            <tbody class="divide-y divide-slate-200">
              ${shown.length === 0 ? `<tr><td colspan="7" class="py-6 text-center text-slate-500">No streams yet. Add courses and streams from <b>+ Create New Batch</b>.</td></tr>` : shown.map(p => {
                const o = ownerFor(p.course, p.stream);
                const c = streamBatchCounts(p.course, p.stream);
                const nk = nextKey(p.course, p.stream);
                const data = `data-course="${esc(p.course)}" data-stream="${esc(p.stream)}"`;
                return `
              <tr>
                <td class="py-2 px-3 font-semibold text-blue-900 text-xs">${esc(p.course)}</td>
                <td class="py-2 px-3 text-xs">${esc(p.stream)}</td>
                <td class="py-2 px-3">${manage ? `<select ${data} onchange="saveStreamOwner(this.dataset.course, this.dataset.stream, 'coordinator_id', this.value)" class="rounded border border-slate-300 px-1.5 py-1 text-xs bg-white max-w-[200px]">${opt(coordOpts, o.coordinator_id)}</select>` : `<span class="text-xs">${esc(o.coordinator_id ? staffName(o.coordinator_id) : '—')}</span>`}</td>
                <td class="py-2 px-3">${manage ? `<select ${data} onchange="saveStreamOwner(this.dataset.course, this.dataset.stream, 'team_lead_id', this.value)" class="rounded border border-slate-300 px-1.5 py-1 text-xs bg-white max-w-[200px]">${opt(tlOpts, o.team_lead_id)}</select>` : `<span class="text-xs">${esc(o.team_lead_id ? staffName(o.team_lead_id) : '—')}</span>`}</td>
                <td class="py-2 px-3 font-semibold text-emerald-700">${c.Active}</td>
                <td class="py-2 px-3 font-semibold text-blue-800">${c.Upcoming}</td>
                <td class="py-2 px-3 text-xs">${nk ? `<span class="font-semibold text-purple-800">${esc(nk.label)}</span>${nk.batch_id ? ` <span class="text-slate-500 font-mono" title="${esc(keyDateBatchFull(nk))}">(${esc(keyDateBatchName(nk))})</span>` : ''} ${esc(niceDate(nk.event_date))} <span class="text-slate-500">(${daysFromToday(nk.event_date) >= 0 ? 'in ' + daysFromToday(nk.event_date) + ' days' : 'ongoing'})</span>` : '<span class="text-slate-400">—</span>'}</td>
              </tr>`; }).join('')}
            </tbody>
          </table>
        </div>
      </div>

      <!-- Key dates overview (read-only; key dates are added on each batch) -->
      <div class="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
        <div class="px-4 py-3 border-b border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 class="font-bold text-slate-900">Upcoming key dates — all batches</h3>
            <p class="text-xs text-slate-500">Key dates are added on each batch: in <b>+ Create New Batch</b>, or later in the <b>Key dates</b> box on the batch page. Click <b>Open</b> to go to the batch.</p>
          </div>
          <label class="text-xs text-slate-600 flex items-center gap-1"><input type="checkbox" ${strState.showPast ? 'checked' : ''} onchange="strState.showPast=this.checked; renderStreamsTab()"> Show past dates</label>
        </div>
        <div class="overflow-x-auto">
          <table class="w-full text-left text-sm">
            <thead><tr class="bg-slate-100 text-xs uppercase text-slate-700">
              <th class="py-2.5 px-3">Batch ID</th><th class="py-2.5 px-3">What</th><th class="py-2.5 px-3">Date</th><th class="py-2.5 px-3">Days left</th>
              <th class="py-2.5 px-3">Course / Stream</th><th class="py-2.5 px-3">Notes</th><th class="py-2.5 px-3"></th>
            </tr></thead>
            <tbody class="divide-y divide-slate-200">
              ${kdAll.length === 0 ? `<tr><td colspan="7" class="py-6 text-center text-slate-500">No key dates yet. Add them from a batch page.</td></tr>` : kdAll.map(k => {
                const dl = daysFromToday(k.event_date);
                return `
              <tr>
                <td class="py-2 px-3 text-xs">${k.batch_id ? `<b class="font-mono text-blue-900" title="${esc(keyDateBatchFull(k))}">${esc(keyDateBatchName(k))}</b>` : '<span class="text-slate-500">All batches</span>'}</td>
                <td class="py-2 px-3 text-xs font-semibold text-purple-800">${esc(k.label)}</td>
                <td class="py-2 px-3 whitespace-nowrap">${esc(niceDate(k.event_date))}${k.end_date && k.end_date !== k.event_date ? ` – ${esc(niceDate(k.end_date))}` : ''}</td>
                <td class="py-2 px-3 text-xs font-semibold ${dl < 0 ? 'text-slate-400' : dl <= 30 ? 'text-red-700' : 'text-slate-700'}">${dl < 0 ? ((k.end_date || k.event_date) >= today ? 'Ongoing' : 'Past') : dl === 0 ? 'Today' : dl + ' days'}</td>
                <td class="py-2 px-3 text-xs text-slate-600">${esc(k.course)} / ${esc(k.stream)}</td>
                <td class="py-2 px-3 text-xs text-slate-600">${esc(k.notes || '')}</td>
                <td class="py-2 px-3 text-right">${k.batch_id ? `<button type="button" onclick="openBatchKeyDates('${esc(k.batch_id)}')" class="px-2.5 py-1 rounded-md bg-blue-900 hover:bg-blue-800 text-white text-[11px] font-semibold">Open</button>` : ''}</td>
              </tr>`; }).join('')}
            </tbody>
          </table>
        </div>
      </div>
    </div>`;
}

async function saveStreamOwner(course, stream, field, value) {
  const o = ownerFor(course, stream);
  const row = { course, stream, coordinator_id: o.coordinator_id || null, team_lead_id: o.team_lead_id || null };
  row[field] = value || null;
  const { error } = await db.from('stream_owners').upsert([row], { onConflict: 'course,stream' });
  strState.msg = error ? `Error saving ${stream}: ${error.message}` : `Saved: ${course} / ${stream} — ${field === 'coordinator_id' ? 'coordinator' : 'team lead'} set to ${value ? staffName(value) : 'not set'}.`;
  await loadExtraData();
  renderStreamsTab();
}

// ---------- Key dates on the "Create New Batch" form ----------
const kdLabelOptions = sel => KEY_DATE_LABELS.map(l => `<option ${l === sel ? 'selected' : ''}>${l}</option>`).join('');

function nbKdReset() { const box = document.getElementById('nb-kd-rows'); if (box) box.innerHTML = ''; }

function nbKdAddRow() {
  const box = document.getElementById('nb-kd-rows');
  const row = document.createElement('div');
  row.className = 'nb-kd-row grid grid-cols-2 md:grid-cols-12 gap-2 items-start p-2 rounded-lg bg-purple-50/60 border border-purple-100';
  row.innerHTML = `
    <div class="col-span-2 md:col-span-3">
      <label class="block text-[11px] font-semibold text-slate-600 mb-1">What *</label>
      <select class="nbkd-label w-full rounded-lg border border-slate-300 px-2 py-1.5 text-xs bg-white" onchange="this.parentElement.querySelector('.nbkd-other').classList.toggle('hidden', this.value !== 'Other')">${kdLabelOptions('Exam Date')}</select>
      <input class="nbkd-other hidden mt-1 w-full rounded-lg border border-slate-300 px-2 py-1 text-xs" maxlength="80" placeholder="Type the name" />
    </div>
    <div class="md:col-span-3">
      <label class="block text-[11px] font-semibold text-slate-600 mb-1">Date *</label>
      <input type="date" class="nbkd-date w-full rounded-lg border border-slate-300 px-2 py-1 text-xs" />
    </div>
    <div class="md:col-span-2">
      <label class="block text-[11px] font-semibold text-slate-600 mb-1">End date</label>
      <input type="date" class="nbkd-end w-full rounded-lg border border-slate-300 px-2 py-1 text-xs" />
    </div>
    <div class="col-span-2 md:col-span-3">
      <label class="block text-[11px] font-semibold text-slate-600 mb-1">Notes</label>
      <input class="nbkd-notes w-full rounded-lg border border-slate-300 px-2 py-1 text-xs" maxlength="300" placeholder="Optional" />
    </div>
    <div class="col-span-2 md:col-span-1 flex md:justify-center md:pt-5">
      <button type="button" onclick="this.closest('.nb-kd-row').remove()" class="px-2 py-1 rounded border border-red-200 bg-white text-red-700 text-xs font-semibold" title="Remove this row">✕ <span class="md:hidden">Remove</span></button>
    </div>`;
  box.appendChild(row);
  // Suggest the next usual date name: Exam Date first, then Results Date.
  const used = [...box.querySelectorAll('.nbkd-label')].map(x => x.value);
  if (used.length > 1 && used.slice(0, -1).includes('Exam Date')) row.querySelector('.nbkd-label').value = used.includes('Results Date') ? 'Exam Registration Closes' : 'Results Date';
  row.querySelector('.nbkd-date').focus();
}

// Returns { rows } ready to save, or { error } if a row is incomplete. Empty rows are ignored.
function nbKdCollect() {
  const rows = [];
  for (const [i, r] of [...document.querySelectorAll('#nb-kd-rows .nb-kd-row')].entries()) {
    const sel = r.querySelector('.nbkd-label').value;
    const label = sel === 'Other' ? r.querySelector('.nbkd-other').value.trim() : sel;
    const event_date = r.querySelector('.nbkd-date').value;
    const end_date = r.querySelector('.nbkd-end').value || null;
    const notes = r.querySelector('.nbkd-notes').value.trim() || null;
    if (!event_date && !end_date && !notes && sel !== 'Other') continue;
    if (!label) return { error: `Key date ${i + 1}: please type a name for "Other".` };
    if (!event_date) return { error: `Key date ${i + 1} (${label}): please choose a date.` };
    if (end_date && end_date < event_date) return { error: `Key date ${i + 1} (${label}): the end date is before the date.` };
    rows.push({ label, event_date, end_date, notes });
  }
  return { rows };
}

// ---------- Key dates on the batch page ----------
const kdState = { msg: '', batchId: null };

const kdViewOnly = () => !can('key_dates', 'create');

async function saveBatchKeyDate() {
  if (kdViewOnly()) return;
  if (!activeBatch) return;
  const sel = document.getElementById('bkd-label').value;
  const label = sel === 'Other' ? document.getElementById('bkd-other').value.trim() : sel;
  const row = {
    batch_id: activeBatch.id, course: activeBatch.course_name, stream: activeBatch.stream_name, label,
    event_date: document.getElementById('bkd-date').value,
    end_date: document.getElementById('bkd-end').value || null,
    notes: document.getElementById('bkd-notes').value.trim() || null
  };
  if (!row.label) { kdState.msg = 'Error: please type a name for "Other".'; return renderBatchKeyDates(); }
  if (!row.event_date) { kdState.msg = 'Error: please choose a date.'; return renderBatchKeyDates(); }
  if (row.end_date && row.end_date < row.event_date) { kdState.msg = 'Error: the end date is before the date.'; return renderBatchKeyDates(); }
  const { error } = await db.from('stream_key_dates').insert([row]);
  kdState.msg = error ? `Error: ${error.message}` : `Added ${row.label} on ${niceDate(row.event_date)}${row.end_date ? ' to ' + niceDate(row.end_date) : ''}.`;
  await loadExtraData();
  renderBatchKeyDates();
}

// From the overview list: open the batch and show its key dates.
async function openBatchKeyDates(batchId) {
  await openBatchWorkspace(batchId);
  setTimeout(() => document.getElementById('ws-kd-card')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 100);
}

function refreshKeyDateViews() {
  if (!document.getElementById('view-batch-workspace').classList.contains('hidden')) { renderBatchKeyDates(); renderBatchHistory(); }
  if (typeof activeHomeTab !== 'undefined' && activeHomeTab === 'streams') renderStreamsTab();
}

async function deleteKeyDate(id) {
  const k = keyDatesCache.find(x => x.id === id);
  if (!k || !confirm(`Remove "${k.label}" (${niceDate(k.event_date)}) for ${k.batch_id ? 'batch ' + keyDateBatchName(k) : k.course + ' / ' + k.stream + ' (all batches)'}?`)) return;
  const { error } = await db.from('stream_key_dates').delete().eq('id', id);
  kdState.msg = strState.msg = error ? `Error: ${error.message}` : `Removed ${k.label} (${niceDate(k.event_date)}).`;
  await loadExtraData();
  refreshKeyDateViews();
}

// Key dates on the batch page: upcoming ones as tags in the header, and the Key dates box
// (this batch's own dates plus any older "all batches of this stream" dates).
async function renderBatchKeyDates() {
  const tags = document.getElementById('ws-key-dates');
  const card = document.getElementById('ws-kd-card');
  if (!tags || !card || !activeBatch) return;
  if (kdState.batchId !== activeBatch.id) { kdState.msg = ''; kdState.batchId = activeBatch.id; }
  if (!keyDatesCache.length) await loadExtraData();
  const today = localDateStr();
  const mine = keyDatesCache.filter(k => keyDateAppliesTo(k, activeBatch)).sort((a, b) => a.event_date.localeCompare(b.event_date));
  const upcoming = mine.filter(k => (k.end_date || k.event_date) >= today);
  const manage = can('key_dates', 'edit');
  const canDelete = k => can('key_dates', 'delete') || (k.created_by === currentUser.user_id && can('key_dates', 'create'));

  tags.innerHTML = upcoming.slice(0, 5).map(k => {
    const dl = daysFromToday(k.event_date);
    return `<span class="text-xs font-semibold px-2.5 py-1 rounded bg-purple-500/20 text-purple-100">📌 ${esc(k.label)}: ${esc(niceDate(k.event_date))} ${dl > 0 ? `(${dl} days)` : dl === 0 ? '(today)' : '(ongoing)'}</span>`;
  }).join('') + (kdViewOnly() ? '' : `<button type="button" onclick="document.getElementById('ws-kd-card').scrollIntoView({behavior:'smooth', block:'start'}); document.getElementById('bkd-date')?.focus()" class="text-xs font-semibold px-2.5 py-1 rounded border border-purple-300/50 text-purple-100 hover:bg-purple-500/30">＋ Add key date</button>`);

  card.innerHTML = `
    <div class="flex flex-wrap items-start justify-between gap-2 mb-3">
      <div>
        <h3 class="text-base font-bold text-slate-900">Key dates for this batch</h3>
        <p class="text-xs text-slate-500">Batch ID <b class="font-mono text-blue-900">${esc(activeBatch.batch_code || '')}</b> · ${esc(activeBatch.course_name)} / ${esc(activeBatch.stream_name)}. These show at the top of this page and on the Calendar.</p>
      </div>
    </div>
    ${kdState.msg ? `<div class="mb-3 p-2.5 rounded-lg text-xs ${kdState.msg.startsWith('Error') ? 'bg-red-50 text-red-700 border border-red-200' : 'bg-emerald-50 text-emerald-800 border border-emerald-200'}">${esc(kdState.msg)}</div>` : ''}
    <div class="space-y-2 mb-4">
      ${mine.length === 0 ? '<p class="text-sm text-slate-500">No key dates yet. Add the exam date, results date and so on below.</p>' : mine.map(k => {
        const dl = daysFromToday(k.event_date);
        const past = (k.end_date || k.event_date) < today;
        return `
        <div class="flex flex-wrap items-center justify-between gap-2 p-3 rounded-lg border ${past ? 'border-slate-200 bg-slate-50 text-slate-400' : 'border-purple-200 bg-purple-50/50'}">
          <div class="min-w-0">
            <span class="font-semibold ${past ? '' : 'text-purple-900'}">📌 ${esc(k.label)}</span>
            <span class="ml-2 text-sm">${esc(niceDate(k.event_date))}${k.end_date && k.end_date !== k.event_date ? ' – ' + esc(niceDate(k.end_date)) : ''}</span>
            <span class="ml-2 text-xs font-semibold ${past ? '' : dl <= 30 ? 'text-red-700' : 'text-slate-600'}">${past ? 'Past' : dl > 0 ? dl + ' days left' : dl === 0 ? 'Today' : 'Ongoing'}</span>
            ${k.batch_id ? '' : '<span class="ml-2 text-[10px] font-semibold px-1.5 py-0.5 rounded bg-slate-200 text-slate-600">All batches of this stream</span>'}
            ${k.notes ? `<div class="text-xs text-slate-600 mt-0.5">${esc(k.notes)}</div>` : ''}
          </div>
          ${canDelete(k) ? `<button type="button" onclick="deleteKeyDate('${esc(k.id)}')" class="px-2 py-1 rounded border border-red-200 bg-white text-red-700 text-[11px] font-semibold">Remove</button>` : ''}
        </div>`; }).join('')}
    </div>
    ${kdViewOnly() ? '<p class="text-xs text-slate-500">You can view key dates; adding them needs the Key Dates – Create permission.</p>' : `<form onsubmit="event.preventDefault(); saveBatchKeyDate();" class="grid grid-cols-2 md:grid-cols-12 gap-2 items-end p-3 rounded-lg bg-slate-50 border border-slate-200">
      <div class="col-span-2 md:col-span-3">
        <label class="block text-[11px] font-semibold text-slate-600 mb-1">What *</label>
        <select id="bkd-label" onchange="document.getElementById('bkd-other').classList.toggle('hidden', this.value !== 'Other')" class="w-full rounded-lg border border-slate-300 px-2 py-1.5 text-xs bg-white">${kdLabelOptions(mine.some(k => k.label === 'Exam Date') ? 'Results Date' : 'Exam Date')}</select>
        <input id="bkd-other" maxlength="80" placeholder="Type the name" class="hidden mt-1 w-full rounded-lg border border-slate-300 px-2 py-1 text-xs" />
      </div>
      <div class="md:col-span-2">
        <label class="block text-[11px] font-semibold text-slate-600 mb-1">Date *</label>
        <input id="bkd-date" type="date" class="w-full rounded-lg border border-slate-300 px-2 py-1 text-xs" />
      </div>
      <div class="md:col-span-2">
        <label class="block text-[11px] font-semibold text-slate-600 mb-1">End date</label>
        <input id="bkd-end" type="date" class="w-full rounded-lg border border-slate-300 px-2 py-1 text-xs" />
      </div>
      <div class="col-span-2 md:col-span-3">
        <label class="block text-[11px] font-semibold text-slate-600 mb-1">Notes</label>
        <input id="bkd-notes" maxlength="300" placeholder="Optional" class="w-full rounded-lg border border-slate-300 px-2 py-1 text-xs" />
      </div>
      <div class="col-span-2 md:col-span-2">
        <button type="submit" class="w-full px-3 py-1.5 rounded-lg bg-purple-700 hover:bg-purple-600 text-white text-xs font-semibold">+ Add key date</button>
      </div>
    </form>`}`;
}


// ==================== 4. ACTIVITY LOG (SuperAdmin only) ====================
// The database writes every entry itself; this screen only reads them.
const ACT_PAGE = 100;
const ACT_ENTITIES = ['Batch', 'Session', 'Key date', 'Mentor', 'Stream owner', 'Course list', 'Duration list', 'User', 'Task', 'Sign-in'];
const ACT_ACTIONS = ['Created', 'Updated', 'Deleted', 'Signed in', 'Sign-in failed', 'Signed out'];
const isAdmin = () => can('activity_log');
const actState = { from: null, to: null, user: '', entity: '', action: '', q: '', rows: [], more: false, loading: false, open: new Set(), msg: '' };

function actDefaultRange() {
  if (actState.from) return;
  const today = localDateStr(new Date());
  actState.to = today;
  actState.from = addDays(today, -30);
}

function actWhen(ts) {
  const d = new Date(ts);
  const p = n => String(n).padStart(2, '0');
  return `${p(d.getDate())}-${MONTHS[d.getMonth()].slice(0, 3)}-${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function actBadge(action) {
  const c = {
    'Created': 'bg-emerald-100 text-emerald-800', 'Updated': 'bg-blue-100 text-blue-800', 'Deleted': 'bg-red-100 text-red-800',
    'Signed in': 'bg-slate-100 text-slate-700', 'Signed out': 'bg-slate-100 text-slate-700', 'Sign-in failed': 'bg-amber-100 text-amber-800'
  }[action] || 'bg-slate-100 text-slate-700';
  return `<span class="inline-block px-2 py-0.5 rounded-full text-[11px] font-semibold ${c}">${esc(action)}</span>`;
}

function actValue(key, v) {
  if (v === null || v === undefined || v === '') return '—';
  if (key === 'mentor_ids' && Array.isArray(v)) {
    if (!v.length) return 'none';
    return v.map(id => (allMentorsCache.find(m => m.id === id) || {}).name || 'removed mentor').join(', ');
  }
  if (key === 'batch_id') { const b = batchById(v); return b ? (b.batch_code || b.batch_name) : v; }
  if (Array.isArray(v)) return v.join(', ') || 'none';
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

function actChangesHtml(ch) {
  if (!ch || typeof ch !== 'object' || !Object.keys(ch).length) return '<p class="text-xs text-slate-500">No further details.</p>';
  const keys = Object.keys(ch).filter(k => !['id', 'created_at', 'created_by', 'updated_at', 'updated_by', 'password_hash'].includes(k));
  const isDiff = keys.every(k => ch[k] && typeof ch[k] === 'object' && !Array.isArray(ch[k]) && ('from' in ch[k] || 'to' in ch[k]));
  const label = k => k.replace(/_/g, ' ');
  if (isDiff) {
    return keys.map(k => `
      <div class="act-chg flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xs py-1 border-t border-slate-100 first:border-t-0">
        <span class="font-semibold text-slate-600 min-w-[7rem]">${esc(label(k))}</span>
        <span class="text-red-700 line-through decoration-red-300">${esc(actValue(k, ch[k].from))}</span>
        <span class="text-slate-400">→</span>
        <span class="text-emerald-800">${esc(actValue(k, ch[k].to))}</span></div>`).join('');
  }
  return `<p class="text-[11px] text-slate-500 mb-1">Record as it was:</p>${keys.map(k => `
    <div class="act-chg flex flex-wrap items-baseline gap-x-2 text-xs py-1 border-t border-slate-100">
      <span class="font-semibold text-slate-600 min-w-[7rem]">${esc(label(k))}</span>
      <span class="text-slate-800">${esc(actValue(k, ch[k]))}</span></div>`).join('')}`;
}

function actQuery() {
  let q = db.from('activity_log').select('*').order('at', { ascending: false }).order('id', { ascending: false });
  if (actState.from) q = q.gte('at', new Date(actState.from + 'T00:00:00').toISOString());
  if (actState.to) q = q.lt('at', new Date(addDays(actState.to, 1) + 'T00:00:00').toISOString());
  if (actState.user) q = q.eq('user_id', actState.user);
  if (actState.entity) q = q.eq('entity', actState.entity);
  if (actState.action) q = q.eq('action', actState.action);
  const s = actState.q.trim().replace(/[%_,()]/g, ' ');
  if (s) q = q.ilike('summary', `%${s}%`);
  return q;
}

async function actLoad(append) {
  if (actState.loading) return;
  actState.loading = true;
  actState.msg = '';
  const offset = append ? actState.rows.length : 0;
  if (!append) { actState.rows = []; actState.open.clear(); }
  renderActivityTab(true);
  const { data, error } = await actQuery().range(offset, offset + ACT_PAGE - 1);
  actState.loading = false;
  if (error) { actState.msg = 'Error: could not load the activity log. ' + error.message; return renderActivityTab(true); }
  actState.rows = actState.rows.concat(data || []);
  actState.more = (data || []).length === ACT_PAGE;
  renderActivityTab(true);
}

function actSet(field, value) { actState[field] = value; actLoad(false); }
let __actSearchTimer = null;
function actSearch(value) { actState.q = value; clearTimeout(__actSearchTimer); __actSearchTimer = setTimeout(() => actLoad(false), 400); }
function actClear() { Object.assign(actState, { from: null, to: null, user: '', entity: '', action: '', q: '' }); actDefaultRange(); actLoad(false); }
function actToggle(id) {
  actState.open.has(id) ? actState.open.delete(id) : actState.open.add(id);
  if (!document.getElementById('view-batch-workspace').classList.contains('hidden')) drawBatchHistory();
  else renderActivityTab(true);
}

function actRowHtml(r, withBatch) {
  const b = r.batch_id ? batchById(r.batch_id) : null;
  const open = actState.open.has(r.id);
  return `
    <tr class="border-b border-slate-100 align-top">
      <td class="px-3 py-2 whitespace-nowrap text-xs text-slate-600">${esc(actWhen(r.at))}</td>
      <td class="px-3 py-2"><div class="font-semibold text-slate-800">${esc(r.user_name || '-')}</div>
        <div class="text-[11px] text-slate-500">${esc(r.user_id || '')}${r.user_role ? ' • ' + esc(r.user_role) : ''}</div></td>
      <td class="px-3 py-2">${actBadge(r.action)}</td>
      <td class="px-3 py-2 text-xs text-slate-600 whitespace-nowrap">${esc(r.entity)}</td>
      <td class="px-3 py-2"><div class="text-slate-800">${esc(r.summary)}</div>
        ${r.changes && r.action !== 'Created' ? `<button type="button" onclick="actToggle(${r.id})" class="mt-1 text-[11px] font-semibold text-blue-800 hover:underline">${open ? 'Hide details' : 'Show details'}</button>` : ''}
        ${open ? `<div class="mt-2 bg-slate-50 rounded-lg p-2">${actChangesHtml(r.changes)}</div>` : ''}</td>
      ${withBatch ? `<td class="px-3 py-2">${b ? `<button type="button" onclick="openBatchWorkspace('${esc(b.id)}')" class="px-2 py-1 bg-blue-900 hover:bg-blue-800 text-white text-[11px] font-semibold rounded-lg whitespace-nowrap">Open ${esc(b.batch_code || 'batch')}</button>` : (r.batch_id ? '<span class="text-[11px] text-slate-400">deleted</span>' : '-')}</td>` : ''}
    </tr>`;
}

function renderActivityTab(keep) {
  const box = document.getElementById('home-tab-activity');
  if (!box) return;
  if (!isAdmin()) { box.innerHTML = '<div class="bg-white rounded-xl border border-slate-200 p-6 text-sm text-slate-600">You do not have access to the activity log.</div>'; return; }
  actDefaultRange();
  if (!keep) return actLoad(false);
  const users = [...new Map(staffCache.map(u => [u.user_id, u])).values()].sort((a, b) => String(a.full_name).localeCompare(String(b.full_name)));
  const opt = (v, label, cur) => `<option value="${esc(v)}" ${v === cur ? 'selected' : ''}>${esc(label)}</option>`;
  const input = 'border border-slate-300 rounded-lg px-2 py-1.5 text-sm bg-white';
  box.innerHTML = `
    <div class="bg-white rounded-xl border border-slate-200 shadow-sm p-4 md:p-6 space-y-4">
      <div class="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 class="text-lg font-bold text-slate-800">Activity Log</h2>
          <p class="text-xs text-slate-500">Every change and sign-in, recorded automatically by the database. Entries cannot be edited or deleted. Passwords are never recorded.</p>
        </div>
        ${can('activity_log', 'export') ? `<button type="button" onclick="exportActivityLog()" class="px-3 py-2 bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold rounded-lg">⬇ Download CSV</button>` : ''}
      </div>
      <div class="grid grid-cols-2 md:grid-cols-6 gap-2 items-end">
        <label class="text-[11px] font-semibold text-slate-600">From<input type="date" value="${esc(actState.from || '')}" onchange="actSet('from', this.value || null)" class="${input} w-full mt-1"></label>
        <label class="text-[11px] font-semibold text-slate-600">To<input type="date" value="${esc(actState.to || '')}" onchange="actSet('to', this.value || null)" class="${input} w-full mt-1"></label>
        <label class="text-[11px] font-semibold text-slate-600">Who<select onchange="actSet('user', this.value)" class="${input} w-full mt-1">
          ${opt('', 'Everyone', actState.user)}${users.map(u => opt(u.user_id, `${u.full_name} (${u.user_id})`, actState.user)).join('')}${opt('SYSTEM', 'System / database', actState.user)}</select></label>
        <label class="text-[11px] font-semibold text-slate-600">Area<select onchange="actSet('entity', this.value)" class="${input} w-full mt-1">
          ${opt('', 'All areas', actState.entity)}${ACT_ENTITIES.map(e => opt(e, e, actState.entity)).join('')}</select></label>
        <label class="text-[11px] font-semibold text-slate-600">Action<select onchange="actSet('action', this.value)" class="${input} w-full mt-1">
          ${opt('', 'All actions', actState.action)}${ACT_ACTIONS.map(a => opt(a, a, actState.action)).join('')}</select></label>
        <label class="text-[11px] font-semibold text-slate-600">Search<input type="search" value="${esc(actState.q)}" oninput="actSearch(this.value)" placeholder="batch ID, topic, mentor…" class="${input} w-full mt-1"></label>
      </div>
      <div class="flex items-center justify-between text-xs text-slate-500">
        <span>${actState.loading ? 'Loading…' : `${actState.rows.length}${actState.more ? '+' : ''} entr${actState.rows.length === 1 ? 'y' : 'ies'}`}</span>
        <button type="button" onclick="actClear()" class="text-blue-800 font-semibold hover:underline">Reset filters</button>
      </div>
      ${actState.msg ? `<p class="text-sm text-red-700">${esc(actState.msg)}</p>` : ''}
      <div class="overflow-x-auto">
        <table class="w-full text-left border-collapse text-sm">
          <thead><tr class="bg-slate-100 text-slate-700 text-xs uppercase border-b border-slate-200">
            <th class="px-3 py-2">When</th><th class="px-3 py-2">Who</th><th class="px-3 py-2">Action</th><th class="px-3 py-2">Area</th><th class="px-3 py-2">What happened</th><th class="px-3 py-2">Batch</th>
          </tr></thead>
          <tbody>${actState.rows.length ? actState.rows.map(r => actRowHtml(r, true)).join('')
            : `<tr><td colspan="6" class="px-3 py-8 text-center text-slate-500">${actState.loading ? 'Loading…' : 'No activity for these filters.'}</td></tr>`}</tbody>
        </table>
      </div>
      ${actState.more ? `<div class="text-center"><button type="button" onclick="actLoad(true)" ${actState.loading ? 'disabled' : ''} class="px-4 py-2 border border-slate-300 rounded-lg text-sm font-semibold text-slate-700 hover:bg-slate-50">Load more</button></div>` : ''}
    </div>`;
}

async function exportActivityLog() {
  if (!can('activity_log', 'export')) return;
  const { data, error } = await actQuery().range(0, 4999);
  if (error) return alert('Could not download the activity log: ' + error.message);
  const rows = [['When', 'User ID', 'Name', 'Role', 'Action', 'Area', 'Batch', 'What happened', 'Details']];
  (data || []).forEach(r => {
    const b = r.batch_id ? batchById(r.batch_id) : null;
    const details = r.changes ? Object.entries(r.changes).filter(([k]) => !['id', 'created_at', 'created_by'].includes(k)).map(([k, v]) =>
      v && typeof v === 'object' && !Array.isArray(v) && ('from' in v || 'to' in v)
        ? `${k}: ${actValue(k, v.from)} -> ${actValue(k, v.to)}` : `${k}: ${actValue(k, v)}`).join('; ') : '';
    rows.push([actWhen(r.at), r.user_id, r.user_name, r.user_role || '', r.action, r.entity, b ? (b.batch_code || b.batch_name) : (r.batch_id ? 'deleted batch' : ''), r.summary, details]);
  });
  downloadCsv(`activity-log_${actState.from || 'all'}_to_${actState.to || 'now'}.csv`, rows);
  if ((data || []).length === 5000) alert('The download holds the latest 5,000 entries. Narrow the dates to get older ones.');
}

// ---------- History box on the batch page ----------
const histState = { batchId: null, rows: [], showAll: false };
async function renderBatchHistory() {
  const card = document.getElementById('ws-history-card');
  if (!card) return;
  if (!isAdmin() || !activeBatch) { card.classList.add('hidden'); return; }
  card.classList.remove('hidden');
  if (histState.batchId !== activeBatch.id) { histState.batchId = activeBatch.id; histState.showAll = false; }
  const { data, error } = await db.from('activity_log').select('*').eq('batch_id', activeBatch.id)
    .order('at', { ascending: false }).order('id', { ascending: false }).limit(200);
  histState.rows = data || [];
  drawBatchHistory(error);
}
function drawBatchHistory(error) {
  const card = document.getElementById('ws-history-card');
  const rows = histState.showAll ? histState.rows : histState.rows.slice(0, 10);
  card.innerHTML = `
    <div class="flex flex-wrap items-center justify-between gap-2 mb-3">
      <div><h3 class="text-base font-bold text-slate-800">History</h3>
        <p class="text-xs text-slate-500">Changes to this batch, its sessions and key dates. Visible to SuperAdmins only.</p></div>
    </div>
    ${error ? `<p class="text-sm text-red-700">Could not load the history: ${esc(error.message)}</p>` : ''}
    ${histState.rows.length ? `
      <div class="overflow-x-auto"><table class="w-full text-left border-collapse text-sm">
        <thead><tr class="bg-slate-100 text-slate-700 text-xs uppercase border-b border-slate-200">
          <th class="px-3 py-2">When</th><th class="px-3 py-2">Who</th><th class="px-3 py-2">Action</th><th class="px-3 py-2">Area</th><th class="px-3 py-2">What happened</th>
        </tr></thead>
        <tbody>${rows.map(r => actRowHtml(r, false)).join('')}</tbody></table></div>
      ${histState.rows.length > 10 ? `<div class="text-center mt-2"><button type="button" onclick="histState.showAll = !histState.showAll; drawBatchHistory()" class="text-xs font-semibold text-blue-800 hover:underline">${histState.showAll ? 'Show fewer' : `Show all ${histState.rows.length}`}</button></div>` : ''}`
      : (error ? '' : '<p class="text-sm text-slate-500">No changes recorded yet. Changes made from now on will appear here.</p>')}`;
}
