// StudyMEDIC Course Calendar — extra modules
//   1. Calendar view (sessions + key dates, month grid)
//   2. Mentor Assignment Report (back-to-back, overloaded, no sessions)
//   3. Streams, Owners & Key Dates (coordinator / team lead per stream, batch counts, key dates)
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
  if (tab === 'calendar') renderCalendar();
  else if (tab === 'report') renderMentorReport();
  else if (tab === 'streams') renderStreamsTab();
}

// ==================== SHARED HELPERS ====================
const canManage = () => currentUser && ['SuperAdmin', 'TeamLead'].includes(currentUser.role);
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
const isLiveAssigned = s => s.confirmation_status !== 'Cancelled' && !s.is_tbc && Array.isArray(s.mentor_ids) && s.mentor_ids.length > 0;

// Batch status from its dates (falls back to the status chosen when it was created).
function batchStatus(b) {
  if (b.course_status === 'Completed') return 'Completed';
  const today = localDateStr();
  if (b.start_date) {
    if (today < b.start_date) return 'Upcoming';
    if (b.end_date && today > b.end_date) return 'Completed';
    return 'Active';
  }
  return b.course_status === 'In-Progress' ? 'Active' : (b.course_status || 'Upcoming');
}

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
  const csv = rows.map(r => r.map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\r\n');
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
      if (currentUser.role !== 'SuperAdmin' && !visibleBatchIds.has(s.batch_id)) return;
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
  if (s.confirmation_status === 'Not done') return 'bg-red-50 text-red-700';
  if (s.is_tbc || ['To be confirmed', 'Pending'].includes(s.confirmation_status)) return 'bg-amber-50 text-amber-800';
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
    : it.s.confirmation_status === 'Not done' ? 'bg-red-500'
    : (it.s.is_tbc || ['To be confirmed', 'Pending'].includes(it.s.confirmation_status)) ? 'bg-amber-400'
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
        <span class="px-2 py-0.5 rounded bg-amber-50 text-amber-800">TBC / Pending</span>
        <span class="px-2 py-0.5 rounded bg-blue-50 text-blue-800">Other status</span>
        <span class="px-2 py-0.5 rounded bg-red-50 text-red-700">Not done</span>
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
const repState = { preset: 'next30', from: null, to: null, course: 'ALL', gap: 30, perDay: 3, weekHours: '', view: 'all', search: '' };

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
            <select onchange="repState.course=this.value; renderMentorReport()" class="rounded-lg border border-slate-300 px-2 py-1.5 text-xs bg-white">
              <option value="ALL">All courses</option>${courses.map(c => `<option value="${esc(c)}" ${c === repState.course ? 'selected' : ''}>${esc(c)}</option>`).join('')}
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
          <button type="button" onclick="exportMentorReport()" class="ml-auto px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold">Download CSV</button>
        </div>
        <p class="text-xs text-slate-500">Showing <b>${esc(niceDate(rep.from))}</b> to <b>${esc(niceDate(rep.to))}</b>. Counts every session that has a mentor assigned, across all courses. Cancelled sessions and sessions marked TBC are left out. Times in different timezones are compared correctly.</p>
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
  const kdBatchOpt = b => `${b.batch_code || b.batch_name} — ${batchStatus(b)}${b.start_date ? ', starts ' + niceDate(b.start_date) : ''}`;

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
  const kdCourses = [...new Set(pairs.map(p => p.course))];
  if (!strState.kdCourse && kdCourses.length) strState.kdCourse = kdCourses[0];
  const kdStreams = pairs.filter(p => p.course === strState.kdCourse).map(p => p.stream);
  if (!kdStreams.includes(strState.kdStream)) strState.kdStream = kdStreams[0] || '';
  const kdBatches = allBatchesCache.filter(b => b.course_name === strState.kdCourse && b.stream_name === strState.kdStream)
    .sort((a, b) => String(a.start_date || '').localeCompare(String(b.start_date || '')) || a.batch_name.localeCompare(b.batch_name));
  if (strState.kdBatch && !kdBatches.some(b => b.id === strState.kdBatch)) strState.kdBatch = '';
  const canDeleteKd = k => manage || k.created_by === currentUser.user_id;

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
                <td class="py-2.5 px-3 text-xs">${esc(r.u.role)}</td>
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

      <!-- Key dates -->
      <div class="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
        <div class="px-4 py-3 border-b border-slate-200 bg-slate-50">
          <h3 class="font-bold text-slate-900">Key dates per batch</h3>
          <p class="text-xs text-slate-500">Exam dates, registration windows, results and so on. Choose a batch so the dates show only on that batch, or <b>All batches of this stream</b> when a date applies to every batch. They also show on the Calendar.</p>
        </div>
        <form id="kd-form" onsubmit="event.preventDefault(); saveKeyDate();" class="p-4 grid grid-cols-1 md:grid-cols-4 gap-3 border-b border-slate-200">
          <div>
            <label class="block text-[11px] font-semibold text-slate-600 mb-1">Course *</label>
            <select id="kd-course" onchange="strState.kdCourse=this.value; strState.kdStream=''; renderStreamsTab()" class="w-full rounded-lg border border-slate-300 px-2 py-1.5 text-xs bg-white">
              ${kdCourses.length ? kdCourses.map(c => `<option value="${esc(c)}" ${c === strState.kdCourse ? 'selected' : ''}>${esc(c)}</option>`).join('') : '<option value="">No courses yet</option>'}
            </select>
          </div>
          <div>
            <label class="block text-[11px] font-semibold text-slate-600 mb-1">Stream *</label>
            <select id="kd-stream" onchange="strState.kdStream=this.value; strState.kdBatch=''; renderStreamsTab()" class="w-full rounded-lg border border-slate-300 px-2 py-1.5 text-xs bg-white">
              ${kdStreams.map(s => `<option value="${esc(s)}" ${s === strState.kdStream ? 'selected' : ''}>${esc(s)}</option>`).join('')}
            </select>
          </div>
          <div>
            <label class="block text-[11px] font-semibold text-slate-600 mb-1">Batch ID *</label>
            <select id="kd-batch" onchange="strState.kdBatch=this.value" class="w-full rounded-lg border border-slate-300 px-2 py-1.5 text-xs bg-white">
              <option value="" ${!strState.kdBatch ? 'selected' : ''}>All batches of this stream</option>
              ${kdBatches.map(b => `<option value="${esc(b.id)}" title="${esc(b.batch_name)}" ${b.id === strState.kdBatch ? 'selected' : ''}>${esc(kdBatchOpt(b))}</option>`).join('')}
            </select>
            ${kdBatches.length ? '' : '<p class="mt-1 text-[10px] text-slate-500">No batches in this stream yet.</p>'}
          </div>
          <div>
            <label class="block text-[11px] font-semibold text-slate-600 mb-1">What *</label>
            <select id="kd-label" onchange="document.getElementById('kd-other').classList.toggle('hidden', this.value !== 'Other')" class="w-full rounded-lg border border-slate-300 px-2 py-1.5 text-xs bg-white">
              ${KEY_DATE_LABELS.map(l => `<option>${l}</option>`).join('')}
            </select>
            <input id="kd-other" maxlength="80" placeholder="Type the name" class="hidden mt-1 w-full rounded-lg border border-slate-300 px-2 py-1 text-xs" />
          </div>
          <div>
            <label class="block text-[11px] font-semibold text-slate-600 mb-1">Date *</label>
            <input id="kd-date" type="date" required class="w-full rounded-lg border border-slate-300 px-2 py-1 text-xs" />
          </div>
          <div>
            <label class="block text-[11px] font-semibold text-slate-600 mb-1">End date (optional)</label>
            <input id="kd-end" type="date" class="w-full rounded-lg border border-slate-300 px-2 py-1 text-xs" />
          </div>
          <div>
            <label class="block text-[11px] font-semibold text-slate-600 mb-1">Notes (optional)</label>
            <input id="kd-notes" maxlength="300" placeholder="e.g. UK centres only" class="w-full rounded-lg border border-slate-300 px-2 py-1 text-xs" />
          </div>
          <div class="md:col-span-4 flex justify-end">
            <button type="submit" ${kdCourses.length ? '' : 'disabled'} class="px-4 py-1.5 rounded-lg bg-purple-700 hover:bg-purple-600 disabled:opacity-40 text-white text-xs font-semibold">+ Add key date</button>
          </div>
        </form>
        <div class="px-4 py-2 flex items-center justify-between text-xs text-slate-600">
          <span>${kdAll.length} key date${kdAll.length === 1 ? '' : 's'} ${strState.showPast ? '(including past)' : '(today onwards)'}</span>
          <label class="flex items-center gap-1"><input type="checkbox" ${strState.showPast ? 'checked' : ''} onchange="strState.showPast=this.checked; renderStreamsTab()"> Show past dates</label>
        </div>
        <div class="overflow-x-auto">
          <table class="w-full text-left text-sm">
            <thead><tr class="bg-slate-100 text-xs uppercase text-slate-700">
              <th class="py-2.5 px-3">Date</th><th class="py-2.5 px-3">Days left</th><th class="py-2.5 px-3">Course</th><th class="py-2.5 px-3">Stream</th><th class="py-2.5 px-3">Batch ID</th>
              <th class="py-2.5 px-3">What</th><th class="py-2.5 px-3">Notes</th><th class="py-2.5 px-3">Added by</th><th class="py-2.5 px-3"></th>
            </tr></thead>
            <tbody class="divide-y divide-slate-200">
              ${kdAll.length === 0 ? `<tr><td colspan="9" class="py-6 text-center text-slate-500">No key dates yet.</td></tr>` : kdAll.map(k => {
                const dl = daysFromToday(k.event_date);
                return `
              <tr>
                <td class="py-2 px-3 whitespace-nowrap">${esc(niceDate(k.event_date))}${k.end_date && k.end_date !== k.event_date ? ` – ${esc(niceDate(k.end_date))}` : ''}</td>
                <td class="py-2 px-3 text-xs font-semibold ${dl < 0 ? 'text-slate-400' : dl <= 30 ? 'text-red-700' : 'text-slate-700'}">${dl < 0 ? ((k.end_date || k.event_date) >= today ? 'Ongoing' : 'Past') : dl === 0 ? 'Today' : dl + ' days'}</td>
                <td class="py-2 px-3 text-xs font-semibold text-blue-900">${esc(k.course)}</td>
                <td class="py-2 px-3 text-xs">${esc(k.stream)}</td>
                <td class="py-2 px-3 text-xs">${k.batch_id ? `<b class="font-mono text-blue-900" title="${esc(keyDateBatchFull(k))}">${esc(keyDateBatchName(k))}</b>` : '<span class="text-slate-500">All batches</span>'}</td>
                <td class="py-2 px-3 text-xs font-semibold text-purple-800">${esc(k.label)}</td>
                <td class="py-2 px-3 text-xs text-slate-600">${esc(k.notes || '')}</td>
                <td class="py-2 px-3 text-[11px] text-slate-500">${esc(k.created_by ? staffName(k.created_by) : '')}</td>
                <td class="py-2 px-3 text-right">${canDeleteKd(k) ? `<button type="button" onclick="deleteKeyDate('${esc(k.id)}')" class="px-2 py-1 rounded border border-red-200 bg-red-50 text-red-700 text-[11px] font-semibold">Remove</button>` : ''}</td>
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

async function saveKeyDate() {
  const labelSel = document.getElementById('kd-label').value;
  const label = labelSel === 'Other' ? document.getElementById('kd-other').value.trim() : labelSel;
  const row = {
    course: document.getElementById('kd-course').value,
    stream: document.getElementById('kd-stream').value,
    batch_id: document.getElementById('kd-batch').value || null,
    label,
    event_date: document.getElementById('kd-date').value,
    end_date: document.getElementById('kd-end').value || null,
    notes: document.getElementById('kd-notes').value.trim() || null
  };
  if (!row.course || !row.stream || !row.label || !row.event_date) { strState.msg = 'Error: please fill course, stream, what and date.'; renderStreamsTab(); return; }
  if (row.end_date && row.end_date < row.event_date) { strState.msg = 'Error: the end date is before the start date.'; renderStreamsTab(); return; }
  const { error } = await db.from('stream_key_dates').insert([row]);
  const target = row.batch_id ? `batch ${batchById(row.batch_id)?.batch_code || batchById(row.batch_id)?.batch_name || ''}` : `all batches of ${row.course} / ${row.stream}`;
  strState.msg = error ? `Error: ${error.message}` : `Added ${row.label} on ${niceDate(row.event_date)}${row.end_date ? ' to ' + niceDate(row.end_date) : ''} for ${target}.`;
  if (!error) { ['kd-date', 'kd-end', 'kd-notes', 'kd-other'].forEach(id => { const el = document.getElementById(id); if (el) el.value = ''; }); }
  await loadExtraData();
  renderStreamsTab();
}

async function deleteKeyDate(id) {
  const k = keyDatesCache.find(x => x.id === id);
  if (!k || !confirm(`Remove "${k.label}" (${niceDate(k.event_date)}) for ${k.batch_id ? 'batch ' + keyDateBatchName(k) : k.course + ' / ' + k.stream + ' (all batches)'}?`)) return;
  const { error } = await db.from('stream_key_dates').delete().eq('id', id);
  strState.msg = error ? `Error: ${error.message}` : `Removed ${k.label} for ${k.stream}.`;
  await loadExtraData();
  renderStreamsTab();
}

// Upcoming key dates for the open batch (its own dates + its stream's shared dates), in the batch header.
async function renderBatchKeyDates() {
  const box = document.getElementById('ws-key-dates');
  if (!box || !activeBatch) return;
  if (!keyDatesCache.length) await loadExtraData();
  const today = localDateStr();
  const list = keyDatesCache.filter(k => keyDateAppliesTo(k, activeBatch) && (k.end_date || k.event_date) >= today).slice(0, 5);
  box.innerHTML = list.map(k => {
    const dl = daysFromToday(k.event_date);
    return `<span class="text-xs font-semibold px-2.5 py-1 rounded bg-purple-500/20 text-purple-100" title="${k.batch_id ? 'This batch only' : 'All batches of this stream'}">📌 ${esc(k.label)}: ${esc(niceDate(k.event_date))} ${dl > 0 ? `(${dl} days)` : dl === 0 ? '(today)' : '(ongoing)'}</span>`;
  }).join('') + `<button type="button" onclick="addKeyDateForBatch()" class="text-xs font-semibold px-2.5 py-1 rounded border border-purple-300/50 text-purple-100 hover:bg-purple-500/30">＋ Add key date</button>`;
}

// Jump to the key-date form with this batch already chosen.
function addKeyDateForBatch() {
  if (!activeBatch) return;
  strState.kdCourse = activeBatch.course_name;
  strState.kdStream = activeBatch.stream_name;
  strState.kdBatch = activeBatch.id;
  strState.msg = '';
  showView('view-home');
  switchHomeTab('streams');
  setTimeout(() => {
    const f = document.getElementById('kd-form');
    if (f) { f.scrollIntoView({ behavior: 'smooth', block: 'center' }); document.getElementById('kd-date')?.focus(); }
  }, 150);
}
