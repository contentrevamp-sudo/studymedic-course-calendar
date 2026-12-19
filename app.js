// StudyMEDIC Course Calendar & Mentor Scheduler
// Data lives in Supabase. Passwords are checked inside the database (see supabase/migrations).
// The publishable key below is safe to ship in the browser: Row Level Security blocks
// every read/write unless the request carries a valid session token from app_login().

registerModule({ key: 'dashboard', name: 'Dashboard', category: 'Dashboard', description: 'Personal dashboard, KPIs and attention list', actions: ['view'], sort: 10, tabs: ['my'] });
registerModule({ key: 'batches', name: 'Course Batches', category: 'Course Management', description: 'Batch list and batch details; Export = course calendar download', actions: ['view', 'create', 'edit', 'delete', 'export'], sort: 20, tabs: ['batches'] });
registerModule({ key: 'sessions', name: 'Live Sessions', category: 'Course Management', description: 'Session schedule inside a batch, Completed tick', actions: ['view', 'create', 'edit', 'delete'], sort: 30 });
registerModule({ key: 'today', name: "Today's Live Classes", category: 'Course Management', description: 'Classes running today', actions: ['view'], sort: 40, tabs: ['today'] });

const SUPABASE_URL = 'https://nonqxmjqucwlcqqgjqft.supabase.co';
const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_BpOygLJRU4lgYAct2F0YLQ_WBmiPITO';

// Course/stream and duration lists come from the database (course_streams, batch_durations).
let COURSE_STREAMS_MAP = {};
// Batch ID short codes from the list: CATALOG_CODES[course] = { code: 'MRCOG', streams: { 'PART-3': 'P3' } }.
let CATALOG_CODES = {};
let DURATIONS = [];
const ADD_NEW = '__add_new__';
const MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December'];
const STATUSES = ['TBC', 'Confirmed', 'Postponed', 'Preponed', 'Cancelled'];
// Older status names (before 16 Dec 2026) that still mean "not confirmed yet".
const TBC_STATUSES = ['TBC', 'To be confirmed', 'Pending', 'Newly added Module'];
function isTbcStatus(st) { return !st || TBC_STATUSES.includes(st); }
// Postponed / Preponed: moved to a new date (it still takes place there); the mentor re-confirms → Confirmed.
const MOVED_STATUSES = ['Postponed', 'Preponed'];
function isConfirmedStatus(st) { return st === 'Confirmed'; }
// Confirmed / Postponed / Preponed sessions must have a mentor (the database enforces this too).
const NEEDS_MENTOR_STATUSES = ['Confirmed', 'Postponed', 'Preponed'];
const NEEDS_MENTOR_MSG = st => `${st} sessions need a mentor. Assign a mentor first, or keep the status as TBC.`;
// Still waiting for the mentor: TBC, or moved and not re-confirmed yet.
function isAwaitingStatus(st) { return isTbcStatus(st) || MOVED_STATUSES.includes(st); }
function statusLabel(st) { return isTbcStatus(st) ? 'TBC' : st === 'Not done' ? 'Cancelled' : st; }
// Cancelled sessions won't run: they don't book the mentor or count as live. (Postponed / Preponed run on their new date.)
const OFF_STATUSES = ['Cancelled'];
function isOffSession(s) { return OFF_STATUSES.includes(s && s.confirmation_status); }
// Minutes ahead of UTC for each timezone option on the session form.
const TZ_OFFSET_MIN = { IST: 330, GMT: 0, PST: -480 };

let db = null;
let currentUser = null;
let activeBatch = null;
let allMentorsCache = [];
let allSessionsCache = [];
let selectedMentorIds = [];
let allBatchesCache = [];     // every batch (not filtered by role)
let visibleBatchIds = new Set(); // batches this user sees on the dashboard
let batchSessionsCache = [];   // sessions of the batch that is open
let editingSessionId = null;   // set while an existing session is being edited

// ==================== HELPERS ====================
// Escape text before putting it into HTML so names/remarks can't inject code.
function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
// Today's date in the user's own (local) timezone, as YYYY-MM-DD.
function localDateStr(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function addDays(dateStr, n) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return localDateStr(new Date(y, m - 1, d + n));
}
function toMinutes(t) {
  const [h, m] = String(t).split(':').map(Number);
  return h * 60 + m;
}
// Convert a session to an absolute [start, end) range in UTC minutes, so sessions
// entered in different timezones can be compared. Sessions ending at/before their
// start time are treated as running past midnight.
function sessionUtcRange(date, start, end, tz) {
  const [y, m, d] = date.split('-').map(Number);
  const dayMin = Date.UTC(y, m - 1, d) / 60000;
  const off = TZ_OFFSET_MIN[tz] ?? 0;
  const s = dayMin + toMinutes(start) - off;
  let e = dayMin + toMinutes(end) - off;
  if (e <= s) e += 1440;
  return [s, e];
}
// A batch's stage on the dashboard.
//   Dropped   : set by hand (Edit batch → status "Dropped") — the batch was cancelled / discontinued
//   Completed : set by hand to close a batch early, or automatically after its end date
//   Upcoming / Running : worked out from the start and end dates; the saved status is used only if there's no start date
const BATCH_STAGES = [
  { key: 'Running',   label: 'Running',   dot: '🟢', badge: 'bg-emerald-50 text-emerald-800 border-emerald-200' },
  { key: 'Upcoming',  label: 'Upcoming',  dot: '🔵', badge: 'bg-blue-50 text-blue-800 border-blue-200' },
  { key: 'Completed', label: 'Completed', dot: '⚪', badge: 'bg-slate-100 text-slate-700 border-slate-300' },
  { key: 'Dropped',   label: 'Dropped',   dot: '🔴', badge: 'bg-red-50 text-red-800 border-red-200' }
];
function batchStage(b) {
  if (!b) return 'Upcoming';
  if (b.course_status === 'Dropped') return 'Dropped';
  if (b.course_status === 'Completed') return 'Completed';
  const today = localDateStr();
  if (b.start_date) {
    if (today < b.start_date) return 'Upcoming';
    if (b.end_date && today > b.end_date) return 'Completed';
    return 'Running';
  }
  return b.course_status === 'In-Progress' ? 'Running' : 'Upcoming';
}
function batchStageBadge(b) {
  const st = BATCH_STAGES.find(x => x.key === batchStage(b));
  return `<span class="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-full border whitespace-nowrap ${st.badge}">${st.dot} ${st.label}</span>`;
}
// ---- One date format for the whole app: DD-MMM-YYYY (e.g. 05-Dec-2026) ----
const MON3 = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// '2026-12-05' (or a Date) -> '05-Dec-2026'
function fmtDMY(d) {
  if (!d) return '';
  if (d instanceof Date) return `${String(d.getDate()).padStart(2, '0')}-${MON3[d.getMonth()]}-${d.getFullYear()}`;
  const [y, m, dd] = String(d).slice(0, 10).split('-');
  if (!y || !m || !dd) return String(d);
  return `${dd.padStart(2, '0')}-${MON3[Number(m) - 1]}-${y}`;
}
// Date/time -> '05-Dec-2026 14:30'
function fmtDMYTime(d) {
  const t = d instanceof Date ? d : new Date(d);
  if (isNaN(t)) return '';
  return `${fmtDMY(t)} ${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`;
}
// For CSV / Excel: turn plain ISO dates ('2026-12-05') inside a cell into DD-MMM-YYYY.
const fmtDMYCell = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? fmtDMY(v) : v;
const shortDate = d => fmtDMY(d);

// ---- Clubbed batches -------------------------------------------------------
// A batch can run inside a "main" batch from a join date (batches.club_parent_id /
// club_join_date). The shared sessions are stored once, in the main batch, so a
// mentor is booked only once. A clubbed batch follows the main batch's sessions
// from its join date, plus any sessions of its own, numbered Session 1, 2, 3…
const clubParentOf = b => (b && b.club_parent_id ? allBatchesCache.find(x => x.id === b.club_parent_id) || null : null);
const clubChildrenOf = b => (b ? allBatchesCache.filter(x => x.club_parent_id === b.id) : []);
const clubJoinDate = b => (b && (b.club_join_date || b.start_date)) || '';
const sesStartMin = s => sessionUtcRange(s.session_date, s.start_time, s.end_time, s.timezone)[0];
// The main-batch session a clubbed batch joins at (batches.club_join_session_id), if one was chosen.
function clubJoinSession(b, pool) {
  if (!b || !b.club_join_session_id) return null;
  return (pool || []).find(s => s.id === b.club_join_session_id) || allSessionsCache.find(s => s.id === b.club_join_session_id) || null;
}
// "from Session 30 (21-Nov-2026)" / "from 21-Nov-2026"
function clubJoinLabel(b) {
  const js = clubJoinSession(b, typeof wsMainSessions !== 'undefined' ? wsMainSessions : []);
  return js ? `${js.session_no} (${fmtDMY(js.session_date)})` : fmtDMY(clubJoinDate(b));
}
const onlyForBatch = s => (s && s.only_for_batch ? allBatchesCache.find(x => x.id === s.only_for_batch) || { id: s.only_for_batch, batch_code: 'another batch' } : null);
// Own sessions + the main batch's sessions from the join point, in time order.
// Each item is a copy with _shared (true for main-batch sessions) and _no (the
// session number to show for THIS batch).
// A main-batch session marked "only for" a clubbed batch (live_sessions.only_for_batch, e.g. the joining
// batch's intro) belongs to that batch only: it is left out of the main batch (unless opts.keepOnlyFor,
// used by the main batch's own session table) and included for that batch even before its join point.
function effectiveBatchSessions(b, pool, opts = {}) {
  pool = pool || allSessionsCache;
  if (!b) return [];
  const own = pool.filter(s => s.batch_id === b.id && (opts.keepOnlyFor || !s.only_for_batch)).map(s => ({ ...s, _shared: false, _onlyFor: onlyForBatch(s) }));
  const p = clubParentOf(b);
  const js = clubJoinSession(b, pool);
  const from = clubJoinDate(b);
  const fromMin = js ? sesStartMin(js) : null;
  const joins = s => s.only_for_batch === b.id || (!s.only_for_batch && (fromMin !== null ? sesStartMin(s) >= fromMin : (!from || s.session_date >= from)));
  const shared = p ? pool.filter(s => s.batch_id === p.id && joins(s)).map(s => ({ ...s, _shared: true, _main: p, _forUs: s.only_for_batch === b.id })) : [];
  const list = [...own, ...shared].sort((x, y) => sesStartMin(x) - sesStartMin(y));
  if (!p) { list.forEach(s => { s._no = s.session_no; }); return list; }
  let n = 0;
  list.forEach(s => {
    // Sessions reserved for this batch in the main timetable (e.g. its intro) keep their label and aren't counted,
    // so the join session is this batch's Session 1.
    if (!s._forUs && /^\s*session\s*\d+\s*$/i.test(s.session_no || '')) { n++; s._no = `Session ${n}`; } else s._no = s.session_no;
  });
  return list;
}
// One-line note for lists: "🔗 Clubbed with SM-B-1011 from 05-Jan-2027" / "🔗 2 batches clubbed in".
function clubNote(b) {
  const p = clubParentOf(b);
  if (p) return `🔗 Clubbed with ${p.batch_code || p.batch_name} from ${clubJoinLabel(b)}`;
  const kids = clubChildrenOf(b);
  return kids.length ? `🔗 Main batch for ${kids.map(k => k.batch_code || k.batch_name).join(', ')}` : '';
}

function sessionHours(s) {
  const [a, b] = sessionUtcRange(s.session_date, s.start_time, s.end_time, s.timezone);
  return (b - a) / 60;
}
function makeClient(token) {
  return window.supabase.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: token ? { 'x-app-token': token } : {} }
  });
}

// ==================== INIT ====================
window.addEventListener('DOMContentLoaded', async () => {
  populateCourseDropdowns();

  const token = localStorage.getItem('sm_session_token');
  const savedUser = localStorage.getItem('sm_current_user');
  if (token && savedUser) {
    db = makeClient(token);
    const { data: ok } = await db.rpc('app_is_signed_in');
    if (ok === true) {
      currentUser = JSON.parse(savedUser);
      enterApp();
      return;
    }
    clearLocalSession();
  }
  db = makeClient(null);
  document.getElementById('login-screen').classList.remove('hidden');
});

function clearLocalSession() {
  localStorage.removeItem('sm_session_token');
  localStorage.removeItem('sm_current_user');
}

function populateCourseDropdowns(keep = {}) {
  const courses = Object.keys(COURSE_STREAMS_MAP);
  const nbCourse = document.getElementById('nb-course');
  const nbDuration = document.getElementById('nb-duration');
  const prevCourse = keep.course ?? nbCourse.value;
  const prevDuration = keep.duration ?? nbDuration.value;

  nbCourse.innerHTML = `<option value="">${courses.length ? 'Select course…' : 'No courses yet — add one'}</option>` +
    courses.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('') +
    `<option value="${ADD_NEW}">+ Add new course…</option>`;
  nbCourse.value = courses.includes(prevCourse) ? prevCourse : '';

  nbDuration.innerHTML = `<option value="">${DURATIONS.length ? 'Select duration…' : 'No durations yet — add one'}</option>` +
    DURATIONS.map(d => `<option value="${esc(d)}">${esc(d)}</option>`).join('') +
    `<option value="${ADD_NEW}">+ Add new duration…</option>`;
  nbDuration.value = DURATIONS.includes(prevDuration) ? prevDuration : '';

  refreshMentorCourseFilter();
  fillStreams(keep.stream);
}

// The Mentor tab's course filter lists every course in the course list or the mentor data.
function refreshMentorCourseFilter() {
  const filterCourse = document.getElementById('filter-mentor-course');
  const prev = filterCourse.value || 'ALL';
  const set = new Set(Object.keys(COURSE_STREAMS_MAP));
  allMentorsCache.forEach(m => { const c = extractMentorCourseStream(m).course; if (c && c !== '-') set.add(c); });
  const courses = [...set].sort((a, b) => a.localeCompare(b));
  filterCourse.innerHTML =
    `<option value="ALL">All Courses (${courses.length})</option>` +
    courses.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
  filterCourse.value = (prev === 'ALL' || courses.includes(prev)) ? prev : 'ALL';
}

function fillStreams(keepStream) {
  const course = document.getElementById('nb-course').value;
  const streams = COURSE_STREAMS_MAP[course] || [];
  const nbStream = document.getElementById('nb-stream');
  const prev = keepStream ?? nbStream.value;
  if (!course) {
    nbStream.innerHTML = `<option value="">Choose a course first</option>`;
    nbStream.value = '';
    nbStream.disabled = true;
    updateBatchPreview();
    return;
  }
  nbStream.disabled = false;
  nbStream.innerHTML = `<option value="">Select stream…</option>` +
    streams.map(s => `<option value="${esc(s)}">${esc(s)}</option>`).join('') +
    `<option value="${ADD_NEW}">+ Add new stream…</option>`;
  nbStream.value = streams.includes(prev) ? prev : (streams.length === 1 ? streams[0] : '');
  updateBatchPreview();
}

// Remember the last real choice in each dropdown, so picking "+ Add new…" can be undone.
const lastChoice = { course: null, stream: null, duration: null };

function onBatchCourseChange() {
  const sel = document.getElementById('nb-course');
  if (sel.value === ADD_NEW) {
    sel.value = Object.keys(COURSE_STREAMS_MAP).includes(lastChoice.course) ? lastChoice.course : '';
    openCatalogAdd('course');
    return;
  }
  lastChoice.course = sel.value;
  fillStreams();
}

function onBatchStreamChange() {
  const sel = document.getElementById('nb-stream');
  if (sel.value === ADD_NEW) {
    const streams = COURSE_STREAMS_MAP[document.getElementById('nb-course').value] || [];
    sel.value = streams.includes(lastChoice.stream) ? lastChoice.stream : '';
    openCatalogAdd('stream');
    return;
  }
  lastChoice.stream = sel.value;
  updateBatchPreview();
}

function onBatchDurationChange() {
  const sel = document.getElementById('nb-duration');
  if (sel.value === ADD_NEW) {
    sel.value = DURATIONS.includes(lastChoice.duration) ? lastChoice.duration : '';
    openCatalogAdd('duration');
    return;
  }
  lastChoice.duration = sel.value;
  updateBatchPreview();
}

// ==================== EDITABLE COURSE / STREAM / DURATION LISTS ====================
async function loadCatalog() {
  const [cRes, dRes] = await Promise.all([
    db.from('course_streams').select('course, stream, course_code, stream_code').order('sort_order').order('created_at'),
    db.from('batch_durations').select('label').order('sort_order').order('created_at')
  ]);
  if (!cRes.error && cRes.data) {
    const map = {};
    const codes = {};
    cRes.data.forEach(r => {
      (map[r.course] = map[r.course] || []).push(r.stream);
      const c = codes[r.course] = codes[r.course] || { code: r.course_code || '', streams: {} };
      if (!c.code && r.course_code) c.code = r.course_code;
      c.streams[r.stream] = r.stream_code || '';
    });
    COURSE_STREAMS_MAP = map;
    CATALOG_CODES = codes;
  }
  if (!dRes.error && dRes.data) {
    DURATIONS = dRes.data.map(r => r.label);
  }
}

let catalogAddKind = null;

function openCatalogAdd(kind) {
  catalogAddKind = kind;
  const course = document.getElementById('nb-course').value;
  if (kind === 'stream' && !course) {
    const errBox = document.getElementById('batch-error');
    errBox.textContent = 'Choose a course first, then add its stream.';
    errBox.classList.remove('hidden');
    return;
  }
  document.getElementById('batch-error').classList.add('hidden');
  const titles = {
    course: 'Add a new course',
    stream: `Add a new stream to ${course}`,
    duration: 'Add a new duration'
  };
  const hints = {
    course: 'Every course needs at least one stream. Leave the stream empty to use the course name.',
    stream: 'The new stream is saved under the course selected above.',
    duration: 'For example: 8M, 2Weeks, 10Days. Spaces are not allowed, because the duration is part of the batch name.'
  };
  document.getElementById('cat-title').textContent = titles[kind];
  document.getElementById('cat-hint').textContent = hints[kind];
  document.getElementById('cat-main').placeholder =
    kind === 'course' ? 'Course name, e.g. FRCOphth' : kind === 'stream' ? 'Stream name, e.g. MRCOG PART-1 OSCE' : 'Duration, e.g. 8M';
  document.getElementById('cat-main').value = '';
  document.getElementById('cat-second').value = '';
  document.getElementById('cat-second-wrap').classList.toggle('hidden', kind !== 'course');
  document.getElementById('cat-error').textContent = '';
  document.getElementById('catalog-add-panel').classList.remove('hidden');
  document.getElementById('cat-main').focus();
}

function closeCatalogAdd() {
  catalogAddKind = null;
  document.getElementById('catalog-add-panel').classList.add('hidden');
}

const tidy = v => v.trim().replace(/\s+/g, ' ');

async function saveCatalogAdd() {
  const errEl = document.getElementById('cat-error');
  const btn = document.getElementById('cat-save-btn');
  errEl.textContent = '';
  const main = tidy(document.getElementById('cat-main').value);
  if (!main) { errEl.textContent = 'Please type a name first.'; return; }

  let keep = {};
  let error = null;
  btn.disabled = true;

  if (catalogAddKind === 'course') {
    if (Object.keys(COURSE_STREAMS_MAP).some(c => c.toLowerCase() === main.toLowerCase())) {
      errEl.textContent = `"${main}" is already in the list.`;
      btn.disabled = false;
      return;
    }
    const stream = tidy(document.getElementById('cat-second').value) || main;
    ({ error } = await db.from('course_streams').insert([{ course: main, stream }]));
    keep = { course: main, stream };
  } else if (catalogAddKind === 'stream') {
    const course = document.getElementById('nb-course').value;
    if ((COURSE_STREAMS_MAP[course] || []).some(s => s.toLowerCase() === main.toLowerCase())) {
      errEl.textContent = `"${main}" is already a stream of ${course}.`;
      btn.disabled = false;
      return;
    }
    ({ error } = await db.from('course_streams').insert([{ course, stream: main }]));
    keep = { course, stream: main };
  } else if (catalogAddKind === 'duration') {
    const label = main.replace(/\s+/g, '');
    if (DURATIONS.some(d => d.toLowerCase() === label.toLowerCase())) {
      errEl.textContent = `"${label}" is already in the list.`;
      btn.disabled = false;
      return;
    }
    ({ error } = await db.from('batch_durations').insert([{ label }]));
    keep = { duration: label };
  }
  btn.disabled = false;

  if (error) {
    errEl.textContent = error.code === '23505' ? 'That entry already exists.' : `Could not save: ${error.message}`;
    return;
  }

  await loadCatalog();
  populateCourseDropdowns(keep);
  lastChoice.course = document.getElementById('nb-course').value;
  lastChoice.stream = document.getElementById('nb-stream').value;
  lastChoice.duration = document.getElementById('nb-duration').value;
  closeCatalogAdd();
}

async function openNewBatchView() {
  if (typeof userCanCreateBatch === 'function' && !userCanCreateBatch()) {
    alert('Your account does not have permission to create batches. Ask a SuperAdmin to allow it in Manage Users.');
    return;
  }
  closeCatalogAdd();
  if (typeof nbKdReset === 'function') nbKdReset();
  await loadCatalog();
  populateCourseDropdowns();
  lastChoice.course = document.getElementById('nb-course').value;
  lastChoice.stream = document.getElementById('nb-stream').value;
  lastChoice.duration = document.getElementById('nb-duration').value;
  showView('view-new-batch');
}

// ==================== LOGIN / LOGOUT ====================
document.getElementById('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errBox = document.getElementById('login-error');
  const btn = document.getElementById('login-btn');
  errBox.classList.add('hidden');
  btn.disabled = true;

  const uid = document.getElementById('login-userid').value.trim().toUpperCase();
  const pwd = document.getElementById('login-password').value;
  const { data, error } = await db.rpc('app_login', { p_user_id: uid, p_password: pwd });
  btn.disabled = false;

  if (error || !data || !data.ok) {
    errBox.textContent = (data && data.error) || 'Could not sign in. Please try again.';
    errBox.classList.remove('hidden');
    return;
  }

  currentUser = {
    ...data.user,
    assigned_courses: Array.isArray(data.user.assigned_courses) ? data.user.assigned_courses : []
  };
  localStorage.setItem('sm_session_token', data.token);
  localStorage.setItem('sm_current_user', JSON.stringify(currentUser));
  db = makeClient(data.token);
  document.getElementById('login-password').value = '';
  document.getElementById('login-screen').classList.add('hidden');
  enterApp();
});

async function handleLogout() {
  try { await db.rpc('app_logout'); } catch (_) {}
  clearLocalSession();
  location.reload();
}

document.getElementById('change-password-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const st = document.getElementById('cp-status');
  const n1 = document.getElementById('cp-new').value;
  if (n1 !== document.getElementById('cp-new2').value) {
    st.className = 'text-xs font-semibold text-red-700';
    st.textContent = 'The two new passwords do not match.';
    return;
  }
  const { data, error } = await db.rpc('app_change_password', { p_old: document.getElementById('cp-old').value, p_new: n1 });
  if (error || !data?.ok) {
    st.className = 'text-xs font-semibold text-red-700';
    st.textContent = data?.error || error?.message || 'Could not change password.';
    return;
  }
  st.className = 'text-xs font-semibold text-emerald-700';
  st.textContent = 'Password updated.';
  e.target.reset();
});

async function enterApp() {
  // Permissions come from the database (role + individual grants / restrictions); nothing is shown until they are known.
  await loadMyAccess();
  await loadRoleNames();
  if (isSuperAdmin()) syncModuleRegistry();
  document.getElementById('app-shell').classList.remove('hidden');
  document.getElementById('header-user-info').textContent =
    `Logged in as ${currentUser.full_name} (${currentUser.user_id} • ${roleLabel(currentUser.role)})`;
  applyAccessUI();
  startAccessWatch();
  if (typeof prefsRestore === 'function') prefsRestore();
  // Clean start: Dashboard selected, nothing else opened, no previous page restored.
  // (If the Dashboard isn't allowed for this user, the first page they may open.)
  activeHomeTab = canOpenTab('my') ? 'my' : (HOME_TABS.find(canOpenTab) || 'my');
  switchHomeTab(activeHomeTab);
  showView('view-home');
  loadCatalog().then(() => populateCourseDropdowns());
}

function showView(viewId) {
  ['view-home', 'view-new-batch', 'view-batch-workspace'].forEach(id => document.getElementById(id).classList.add('hidden'));
  document.getElementById(viewId).classList.remove('hidden');
  if (viewId === 'view-home') loadHomeDashboard();
}

const HOME_TABS = ['my', 'batches', 'mentors', 'today', 'calendar', 'report', 'streams', 'mgmt', 'activity', 'sent', 'approvals', 'access', 'mentordir', 'teamdir', 'tasks', 'todo'];
let activeHomeTab = 'my';   // every sign-in lands on the Dashboard

function switchHomeTab(tab) {
  if (tab === 'mentors') tab = 'mentordir';   // Mentor Occupancy was merged into Mentor Directory (18 Dec 2026)
  if (!HOME_TABS.includes(tab)) tab = 'my';
  activeHomeTab = tab;
  HOME_TABS.forEach(t => {
    document.getElementById(`home-tab-${t}`).classList.add('hidden');
    const btn = document.getElementById(`tab-btn-${t}`);
    btn.classList.remove('border-blue-900', 'text-blue-900');
    btn.classList.add('border-transparent', 'text-slate-500');
  });
  document.getElementById(`home-tab-${tab}`).classList.remove('hidden');
  const activeBtn = document.getElementById(`tab-btn-${tab}`);
  activeBtn.classList.add('border-blue-900', 'text-blue-900');
  activeBtn.classList.remove('border-transparent', 'text-slate-500');
  // Pages the user has no permission for are not rendered (menus hide them too; the database refuses the data changes).
  if (!canOpenTab(tab)) {
    document.getElementById(`home-tab-${tab}`).innerHTML = accessDeniedHtml(tab);
    if (typeof sbMark === 'function') sbMark(tab);
    return;
  }
  if (typeof renderExtraTab === 'function') renderExtraTab(tab);
}

function extractMentorCourseStream(m) {
  const tags = Array.isArray(m.courses) ? m.courses : [];
  const pairTag = tags.find(t => String(t).includes(' :: '));
  if (pairTag) {
    const [course, stream] = String(pairTag).split(' :: ');
    return { course: course.trim(), stream: stream.trim() };
  }
  return { course: tags[0] || '-', stream: tags[0] || '-' };
}

// If the session expired, send the user back to the login screen.
async function ensureSignedIn() {
  const { data } = await db.rpc('app_is_signed_in');
  if (data !== true) {
    clearLocalSession();
    alert('Your session has expired. Please sign in again.');
    location.reload();
    return false;
  }
  return true;
}

// ==================== WELCOME GREETING ====================
// "Good morning / afternoon / evening, <first name>" using the user's own clock.
function greetingFor(hour) {
  if (hour >= 5 && hour < 12) return { text: 'Good morning', icon: '🌅' };
  if (hour >= 12 && hour < 17) return { text: 'Good afternoon', icon: '☀️' };
  if (hour >= 17 && hour < 21) return { text: 'Good evening', icon: '🌆' };
  return { text: 'Good evening', icon: '🌙' };
}

let __greetCounts = { today: 0, pending: 0 };
function renderGreeting(todayCount, pendingCount) {
  if (todayCount !== undefined) __greetCounts = { today: todayCount, pending: pendingCount };
  if (!currentUser) return;
  const now = new Date();
  const g = greetingFor(now.getHours());
  const first = String(currentUser.full_name || currentUser.user_id || '').trim().split(/\s+/)[0] || 'there';
  const dateText = `${now.toLocaleDateString('en-GB', { weekday: 'long' })}, ${fmtDMY(now)}`;
  const { today, pending } = __greetCounts;
  const todayText = today === 0 ? 'No live classes today' : `${today} live class${today === 1 ? '' : 'es'} today`;
  const pendingText = pending ? ` · ${pending} session${pending === 1 ? '' : 's'} waiting for confirmation` : '';
  document.getElementById('welcome-icon').textContent = g.icon;
  document.getElementById('welcome-title').textContent = `${g.text}, ${first}!`;
  document.getElementById('welcome-sub').textContent = `${dateText} · ${todayText}${pendingText}`;
}
// Keep the greeting right if the app stays open across morning/afternoon/evening.
setInterval(() => renderGreeting(), 60 * 1000);

// ==================== HOME DASHBOARD ====================
let kpiLists = { running: [], assigned: [], today: [], pending: [] };
function hasMentor(s) { return !s.is_tbc && Array.isArray(s.mentor_ids) && s.mentor_ids.length > 0; }
function isConfirmedSession(s) { return s.confirmation_status === 'Confirmed' || s.confirmation_status === 'Completed'; }
function isPendingSession(s) { return s.is_tbc || isAwaitingStatus(s.confirmation_status); }
let dashBatches = [];
let batchStageFilter = 'all';
function setBatchStageFilter(k) { batchStageFilter = k; renderBatchesTable(); }
// Coordinators and Team Leads can narrow the list to their own batches (starts on "My batches").
let batchOwnerScope = null;   // 'mine' | 'all'; null = not chosen yet
const isOwnBatch = b => !!currentUser && (b.coordinator_id === currentUser.user_id || b.team_lead_id === currentUser.user_id);
const canScopeBatches = () => !!currentUser && !isSuperAdmin() && dashBatches.some(isOwnBatch);
function setBatchOwnerScope(k) { batchOwnerScope = k; renderBatchesTable(); if (typeof prefsSave === 'function') prefsSave(); }

// Course Batches tab: stage pills (Running / Upcoming / Completed / Dropped) and the table.
function renderBatchesTable() {
  const bTbody = document.getElementById('batches-tbody');
  const bar = document.getElementById('batch-stage-bar');
  const scoped = canScopeBatches();
  if (scoped && !batchOwnerScope) batchOwnerScope = 'mine';
  const mineOnly = scoped && batchOwnerScope === 'mine';
  const base = mineOnly ? dashBatches.filter(isOwnBatch) : dashBatches;
  const counts = { all: base.length };
  BATCH_STAGES.forEach(st => counts[st.key] = base.filter(b => batchStage(b) === st.key).length);
  if (bar) {
    const pill = (k, label, dot) => `<button type="button" onclick="setBatchStageFilter('${k}')" aria-pressed="${batchStageFilter === k}"
      class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border text-xs font-semibold ${batchStageFilter === k ? 'bg-blue-900 text-white border-blue-900' : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'}">
      ${dot ? `<span aria-hidden="true">${dot}</span>` : ''}${label} <span class="${batchStageFilter === k ? 'text-blue-100' : 'text-slate-500'}">${counts[k]}</span></button>`;
    const scopeBtn = (k, label, n) => `<button type="button" onclick="setBatchOwnerScope('${k}')" aria-pressed="${batchOwnerScope === k}"
      class="px-3 py-1.5 text-xs font-bold ${batchOwnerScope === k ? 'bg-blue-900 text-white' : 'bg-white text-slate-700 hover:bg-slate-50'}">${label} <span class="${batchOwnerScope === k ? 'text-blue-100' : 'text-slate-500'}">${n}</span></button>`;
    const scopeHtml = scoped ? `<div class="inline-flex rounded-full border border-slate-300 overflow-hidden mr-2" role="group" aria-label="Whose batches">
      ${scopeBtn('mine', '👤 My batches', dashBatches.filter(isOwnBatch).length)}${scopeBtn('all', 'All batches', dashBatches.length)}</div>` : '';
    bar.innerHTML = scopeHtml + pill('all', mineOnly ? 'All stages' : 'All batches', '') + BATCH_STAGES.map(st => pill(st.key, st.label, st.dot)).join('');
  }
  const order = { Running: 0, Upcoming: 1, Completed: 2, Dropped: 3 };
  const rows = base
    .filter(b => batchStageFilter === 'all' || batchStage(b) === batchStageFilter)
    .map((b, i) => ({ b, i })).sort((x, y) => order[batchStage(x.b)] - order[batchStage(y.b)] || x.i - y.i).map(x => x.b);
  if (dashBatches.length === 0) {
    bTbody.innerHTML = `<tr><td colspan="8" class="py-10 text-center text-slate-500">No batches found.</td></tr>`;
    return;
  }
  if (!rows.length) {
    bTbody.innerHTML = `<tr><td colspan="8" class="py-10 text-center text-slate-500">No ${batchStageFilter === 'all' ? '' : esc(batchStageFilter.toLowerCase()) + ' '}batches${mineOnly ? ' of yours. <button type="button" onclick="setBatchOwnerScope(\'all\')" class="font-semibold text-blue-800 hover:underline">Show all batches</button>' : '.'}</td></tr>`;
    return;
  }
  bTbody.innerHTML = rows.map(b => {
    const bSes = effectiveBatchSessions(b).filter(s => !isOffSession(s));
    const conf = bSes.filter(s => s.confirmation_status === 'Confirmed').length;
    const pend = bSes.filter(s => s.is_tbc || isAwaitingStatus(s.confirmation_status)).length;
    const dropped = batchStage(b) === 'Dropped';
    return `
      <tr class="hover:bg-slate-50 ${dropped ? 'opacity-60' : ''}">
        <td class="py-3.5 px-4 font-mono text-xs font-bold text-blue-900">${esc(b.batch_code || '-')}</td>
        <td class="py-3.5 px-4 font-semibold text-slate-900"><span class="${dropped ? 'line-through decoration-red-300' : ''}">${esc(b.batch_name)}</span>${clubNote(b) ? `<div class="club-note">${esc(clubNote(b))}</div>` : ''}</td>
        <td class="py-3.5 px-4"><div>${batchStageBadge(b)}</div>${b.start_date ? `<div class="text-[11px] text-slate-500 mt-1 whitespace-nowrap">${esc(shortDate(b.start_date))}${b.end_date ? ' – ' + esc(shortDate(b.end_date)) : ''}</div>` : ''}</td>
        <td class="py-3.5 px-4">
          <span class="font-semibold text-slate-800">${esc(b.course_name)}</span>
          <span class="block text-xs text-blue-700">${esc(b.stream_name)}</span>
        </td>
        <td class="py-3.5 px-4 text-xs font-mono">${esc(b.coordinator_id || '-')}</td>
        <td class="py-3.5 px-4 text-xs font-mono">${esc(b.team_lead_id || '-')}</td>
        <td class="py-3.5 px-4">
          <span class="font-semibold text-emerald-700">${conf}</span> / ${bSes.length}
          ${pend > 0 && !dropped ? `<span class="ml-2 text-xs bg-amber-100 text-amber-800 px-2 py-0.5 rounded-full">${pend} pending</span>` : ''}
        </td>
        <td class="py-3.5 px-4 text-right">
          <div class="batch-actions flex flex-wrap justify-end gap-1.5 ml-auto">
          ${can('batches', 'export') ? `<span class="inline-flex rounded-lg border border-slate-300 overflow-hidden align-middle whitespace-nowrap" title="Download the course calendar">
            <button onclick="downloadCourseCalendarPdf('${esc(b.id)}')" class="px-2 py-1.5 hover:bg-slate-100 text-slate-700 text-xs font-semibold">⬇ PDF</button>
            <button onclick="downloadCourseCalendarExcel('${esc(b.id)}')" class="px-2 py-1.5 border-l border-slate-300 hover:bg-slate-100 text-slate-700 text-xs font-semibold">Excel</button>
          </span>` : ''}
          ${typeof canEditBatch === 'function' && canEditBatch(b) ? `<button onclick="openEditBatch('${esc(b.id)}')" class="px-3 py-1.5 whitespace-nowrap border border-slate-300 hover:bg-slate-100 text-slate-700 text-xs font-semibold rounded-lg">✎ Edit</button>` : ''}
          ${typeof canDeleteBatches === 'function' && canDeleteBatches() ? `<button onclick="openDeleteBatch('${esc(b.id)}')" title="Delete batch" aria-label="Delete batch ${esc(b.batch_code)}" class="px-2.5 py-1.5 whitespace-nowrap border border-red-200 hover:bg-red-50 text-red-700 text-xs font-semibold rounded-lg">🗑</button>` : ''}
          <button onclick="openBatchWorkspace('${esc(b.id)}')" class="px-3 py-1.5 whitespace-nowrap bg-blue-900 hover:bg-blue-800 text-white text-xs font-semibold rounded-lg">
            Open Schedule &rarr;
          </button>
          </div>
        </td>
      </tr>`;
  }).join('');
}

// The database hands back at most 1,000 rows per request, so read big tables page by page.
// build() must return a fresh, fully ordered query each time.
async function fetchAllRows(build, pageSize = 1000) {
  const rows = [];
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await build().range(from, from + pageSize - 1);
    if (error) return { data: rows, error };
    rows.push(...(data || []));
    if (!data || data.length < pageSize) return { data: rows, error: null };
  }
}

async function loadHomeDashboard() {
  const [bRes, sRes, mRes] = await Promise.all([
    fetchAllRows(() => db.from('batches').select('*').order('created_at', { ascending: false }).order('id')),
    fetchAllRows(() => db.from('live_sessions').select('*').order('session_date', { ascending: true }).order('id')),
    fetchAllRows(() => db.from('mentors').select('*').order('mentor_code', { ascending: true }).order('id'))
  ]);
  if (bRes.error || sRes.error || mRes.error) {
    if (!(await ensureSignedIn())) return;
  }

  let batches = bRes.data || [];
  allBatchesCache = batches;
  allSessionsCache = sRes.data || [];
  allMentorsCache = mRes.data || [];
  refreshMentorCourseFilter();
  if (typeof refreshMyPermissions === 'function') refreshMyPermissions();

  if (!scopeAll() && currentUser.assigned_courses.length > 0) {
    batches = batches.filter(b =>
      b.coordinator_id === currentUser.user_id || currentUser.assigned_courses.includes(b.course_name)
    );
  }

  visibleBatchIds = new Set(batches.map(b => b.id));
  const visibleSessions = isSuperAdmin()
    ? allSessionsCache
    : allSessionsCache.filter(s => visibleBatchIds.has(s.batch_id));

  const todayStr = localDateStr();
  const active = visibleSessions.filter(s => !isOffSession(s));
  // Confirmed = confirmed classes still to happen (today onwards), in any batch.
  // A class lasts a few hours on one day, so nothing "runs"; not-yet-confirmed classes are under Pending.
  const running = active.filter(s => s.session_date >= todayStr && isConfirmedSession(s));
  const assigned = running.filter(s => hasMentor(s));
  const todayList = active.filter(s => s.session_date === todayStr);
  // Pending = still to happen (today onwards) and either no mentor yet or not confirmed.
  const pending = active.filter(s => s.session_date >= todayStr && isPendingSession(s));
  kpiLists = { running, assigned, today: todayList, pending };

  document.getElementById('kpi-running').textContent = running.length;
  document.getElementById('kpi-assigned').textContent = assigned.length;
  document.getElementById('kpi-today').textContent = todayList.length;
  document.getElementById('kpi-pending').textContent = pending.length;
  renderGreeting(todayList.length, pending.length);

  dashBatches = batches;
  renderBatchesTable();

  renderMentorOccupancyTable();
  if (typeof loadExtraData === 'function') loadExtraData().then(() => {
    renderExtraTab(activeHomeTab);
    if (typeof myAfterHomeLoad === 'function') myAfterHomeLoad();   // opens "My Dashboard" on first load if the user has batches
  });

  const tDiv = document.getElementById('today-list');
  if (todayList.length === 0) {
    tDiv.innerHTML = `<p class="text-sm text-slate-500 text-center py-6">No live sessions scheduled for today.</p>`;
  } else {
    const byTime = [...todayList].sort((x, y) => sessionUtcRange(x.session_date, x.start_time, x.end_time, x.timezone)[0] - sessionUtcRange(y.session_date, y.start_time, y.end_time, y.timezone)[0]);
    tDiv.innerHTML = byTime.map(s => {
      const b = allBatchesCache.find(x => x.id === s.batch_id) || {};
      const mentors = s.is_tbc ? 'TBC' : (s.mentor_ids || []).map(id => allMentorsCache.find(m => m.id === id)?.name || 'Doctor').join(', ') || 'Unassigned';
      return `
      <div class="p-4 rounded-lg border border-slate-200 flex items-center justify-between gap-3">
        <div class="min-w-0">
          <span class="text-xs font-mono font-bold text-blue-800">${esc(s.start_time.slice(0,5))} - ${esc(s.end_time.slice(0,5))} ${esc(s.timezone)}</span>
          <h4 class="font-semibold text-slate-900">${esc(s.session_name)}</h4>
          <p class="text-xs text-slate-600">${esc(s.session_no)} · Batch: <b>${esc(b.batch_name || '-')}</b></p>
          <p class="text-xs text-slate-500">${esc(b.course_name || '')}${b.stream_name ? ' / ' + esc(b.stream_name) : ''} · Mentor: <b>${esc(mentors)}</b></p>
        </div>
        <span class="shrink-0 text-xs font-semibold px-3 py-1 rounded-full bg-blue-50 text-blue-800">${esc(s.confirmation_status)}</span>
      </div>`; }).join('');
  }
}

// Monday–Sunday of the current week, as YYYY-MM-DD strings.
function currentWeekRange() {
  const now = new Date();
  const dow = (now.getDay() + 6) % 7; // Monday = 0
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - dow);
  return [localDateStr(monday), addDays(localDateStr(monday), 6)];
}

function renderMentorOccupancyTable() {
  const selectedCourse = document.getElementById('filter-mentor-course').value;
  const query = document.getElementById('search-mentor-input').value.trim().toLowerCase();
  const statusFilter = (document.getElementById('filter-mentor-status') || {}).value || 'current';
  const [weekStart, weekEnd] = currentWeekRange();
  const manage = can('mentors', 'edit');

  const rows = allMentorsCache.filter(m => {
    const { course, stream } = extractMentorCourseStream(m);
    const removed = m.status === 'Not eligible';
    if (statusFilter === 'current' && removed) return false;
    if (statusFilter === 'active' && !m.is_active) return false;
    if (statusFilter === 'inactive' && (m.is_active || removed)) return false;
    if (statusFilter === 'removed' && !removed) return false;
    if (selectedCourse !== 'ALL' && course !== selectedCourse) return false;
    if (query && ![m.name, stream, course, m.mentor_code, m.email, m.designation].some(v => String(v || '').toLowerCase().includes(query))) return false;
    return true;
  });

  const doctors = new Set(rows.map(m => m.mentor_code)).size;
  document.getElementById('mentor-count-badge').textContent = `${doctors} mentor${doctors === 1 ? '' : 's'} · ${rows.length} stream entr${rows.length === 1 ? 'y' : 'ies'}`;

  document.getElementById('mentors-tbody').innerHTML = rows.map(m => {
    const { course, stream } = extractMentorCourseStream(m);
    const live = s => !isOffSession(s) && !s.is_tbc && Array.isArray(s.mentor_ids);

    const rowSes = allSessionsCache.filter(s => live(s) && s.mentor_ids.includes(m.id));

    const sameDoctorIds = new Set(
      allMentorsCache.filter(x => x.name.trim().toLowerCase() === m.name.trim().toLowerCase()).map(x => x.id)
    );
    const weekSes = allSessionsCache.filter(s =>
      live(s) && s.session_date >= weekStart && s.session_date <= weekEnd &&
      s.mentor_ids.some(id => sameDoctorIds.has(id))
    );
    const weekHrs = weekSes.reduce((sum, s) => sum + sessionHours(s), 0);
    const avail = Math.max(0, Number(m.weekly_max_hours || 15) - weekHrs);

    return `
      <tr class="hover:bg-slate-50">
        <td class="py-3 px-4 font-mono text-xs text-slate-500">${esc(m.mentor_code || '-')}</td>
        <td class="py-3 px-4"><div class="font-semibold text-slate-900">${esc(m.name)}</div>${m.designation ? `<div class="text-[11px] text-slate-500">${esc(m.designation)}</div>` : ''}</td>
        <td class="py-3 px-4 text-xs font-bold text-blue-900">${esc(course)}</td>
        <td class="py-3 px-4 text-xs font-medium text-slate-700">${esc(stream)}</td>
        <td class="py-3 px-4 font-semibold">${rowSes.length}</td>
        <td class="py-3 px-4">${weekHrs.toFixed(1)} hrs</td>
        <td class="py-3 px-4 text-emerald-700 font-semibold">${avail.toFixed(1)} hrs</td>
        <td class="py-3 px-4">
          ${typeof mentorStatusChip === 'function' ? mentorStatusChip(m.status || (m.is_active ? 'Active' : 'Inactive')) : esc(m.status || '')}
        </td>
        <td class="py-3 px-4">
          <button type="button" onclick="openMentorProfile('${esc(m.mentor_code)}')" class="px-3 py-1.5 ${manage ? 'bg-blue-900 hover:bg-blue-800 text-white' : 'border border-slate-300 text-slate-700 hover:bg-slate-50'} text-xs font-semibold rounded-lg whitespace-nowrap">${manage ? 'Manage' : 'View'}</button>
        </td>
      </tr>`;
  }).join('');
}

// ==================== CREATE NEW BATCH ====================
function updateBatchPreview() {
  const parts = [
    document.getElementById('nb-course').value,
    document.getElementById('nb-stream').value.replace(/\s+/g, '-'),
    document.getElementById('nb-duration').value,
    document.getElementById('nb-tag').value.trim().replace(/\s+/g, '-'),
    document.getElementById('nb-month').value + document.getElementById('nb-year').value
  ].filter(Boolean);
  document.getElementById('batch-name-preview').textContent =
    document.getElementById('nb-course').value ? parts.join('_') : '—';
  nbCodePreview();
}

// Batch ID preview on Create New Batch: SM-[COURSE]-[STREAM]-[YYMM]-[SEQ], worked out by the database.
let nbCodeTimer = null, nbCodeAsk = 0;
function nbCodePreview() {
  const box = document.getElementById('nb-code-preview');
  if (!box) return;
  const v = id => (document.getElementById(id) || {}).value || '';
  const course = v('nb-course'), stream = v('nb-stream');
  if (!course || !stream || stream === ADD_NEW || course === ADD_NEW) { box.textContent = 'Choose course & stream'; return; }
  clearTimeout(nbCodeTimer);
  nbCodeTimer = setTimeout(async () => {
    const ask = ++nbCodeAsk;
    const { data, error } = await db.rpc('next_batch_code', { p_course: course, p_stream: stream, p_month: v('nb-month') || null, p_year: v('nb-year') || null, p_start: v('nb-start') || null });
    if (ask !== nbCodeAsk) return;
    box.textContent = error || !data ? 'Set when saved' : data;
  }, 250);
}
document.addEventListener('change', e => { if (e.target && e.target.id === 'nb-start') nbCodePreview(); });

document.getElementById('new-batch-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errBox = document.getElementById('batch-error');
  errBox.classList.add('hidden');
  if ([ 'nb-course', 'nb-stream', 'nb-duration' ].some(id => !document.getElementById(id).value || document.getElementById(id).value === ADD_NEW)) {
    errBox.textContent = 'Please choose a course, a stream and a duration.';
    errBox.classList.remove('hidden');
    return;
  }

  // Optional key dates typed on the form are checked before anything is saved.
  const kd = typeof nbKdCollect === 'function' ? nbKdCollect() : { rows: [] };
  if (kd.error) {
    errBox.textContent = kd.error;
    errBox.classList.remove('hidden');
    return;
  }

  // Coordinator ID and Team Lead ID are filled in by the database.
  const { data, error } = await db.from('batches').insert([{
    course_name: document.getElementById('nb-course').value,
    stream_name: document.getElementById('nb-stream').value,
    duration: document.getElementById('nb-duration').value,
    intake_month: document.getElementById('nb-month').value,
    intake_year: document.getElementById('nb-year').value,
    batch_name: document.getElementById('batch-name-preview').textContent,
    start_date: document.getElementById('nb-start').value || null,
    end_date: document.getElementById('nb-end').value || null,
    course_status: document.getElementById('nb-status').value
  }]).select().single();

  if (error) {
    errBox.textContent = error.message;
    errBox.classList.remove('hidden');
    return;
  }
  let kdError = null;
  if (kd.rows.length) {
    const res = await db.from('stream_key_dates').insert(kd.rows.map(r => ({ ...r, batch_id: data.id, course: data.course_name, stream: data.stream_name })));
    kdError = res.error;
    if (typeof loadExtraData === 'function') await loadExtraData();
  }
  await openBatchWorkspace(data.id);
  if (kdError) alert(`The batch was created, but its key dates could not be saved: ${kdError.message}. You can add them in the Key dates box on this page.`);
});

// ==================== BATCH WORKSPACE ====================
async function openBatchWorkspace(batchId) {
  showView('view-batch-workspace');
  selectedMentorIds = [];
  setSessionFormMode(null);
  document.getElementById('clash-alert-box').classList.add('hidden');
  document.getElementById('session-success-box').classList.add('hidden');
  document.getElementById('ses-show-all-course').checked = false;

  const [bRes, sRes, mRes] = await Promise.all([
    db.from('batches').select('*').eq('id', batchId).single(),
    db.from('live_sessions').select('*').eq('batch_id', batchId).order('sl_no', { ascending: true }),
    db.from('mentors').select('*').order('name', { ascending: true }),
    typeof chLoad === 'function' ? chLoad(true) : null
  ]);
  if (bRes.error) {
    if (await ensureSignedIn()) showView('view-home');
    return;
  }

  activeBatch = bRes.data;
  // Keep the shared batch list current (e.g. a batch that was just created).
  const bi = allBatchesCache.findIndex(x => x.id === activeBatch.id);
  if (bi >= 0) allBatchesCache[bi] = activeBatch; else allBatchesCache.unshift(activeBatch);
  const sessions = sRes.data || [];
  batchSessionsCache = sessions;
  allMentorsCache = mRes.data || [];
  // Clubbed batch: also fetch the main batch's sessions from the join date (shown read-only here).
  let mainSessions = [];
  const mainB = clubParentOf(activeBatch);
  if (mainB) {
    // All of them: sessions "only for" this batch (e.g. its intro) can come before the join point.
    const { data: ms } = await db.from('live_sessions').select('*').eq('batch_id', mainB.id);
    mainSessions = ms || [];
  }
  wsMainSessions = mainSessions;
  const shown = effectiveBatchSessions(activeBatch, [...sessions, ...mainSessions], { keepOnlyFor: true });

  document.getElementById('ws-batch-code').textContent = activeBatch.batch_code || 'BATCH';
  document.getElementById('ws-stage').innerHTML = batchStageBadge(activeBatch);
  document.getElementById('ws-course-name').textContent = activeBatch.course_name;
  document.getElementById('ws-stream-name').textContent = activeBatch.stream_name;
  document.getElementById('ws-batch-name').textContent = activeBatch.batch_name;
  document.getElementById('ws-edit-batch').classList.toggle('hidden', !(typeof canEditBatch === 'function' && canEditBatch(activeBatch)));
  document.getElementById('ses-form-card').classList.toggle('hidden', !canEditActiveBatch());
  document.getElementById('ws-viewonly').classList.toggle('hidden', canEditActiveBatch());
  document.getElementById('ws-coord-id').textContent = activeBatch.coordinator_id || '-';
  document.getElementById('ws-tl-id').textContent = activeBatch.team_lead_id || 'Not mapped';
  document.getElementById('ws-total-sessions').textContent = shown.length;
  const regular = shown.filter(s => /^\s*session\s*\d+\s*$/i.test(s._no || '')).length;
  document.getElementById('ses-no').value = `Session ${(mainB ? regular : sessions.filter(s => !s.only_for_batch).length) + 1}`;
  sesOnlyForSetup();
  renderClubBanner();

  refreshWorkspaceMentors();
  renderSessionRows(shown);
  if (typeof renderBatchKeyDates === 'function') renderBatchKeyDates();
  if (typeof renderBatchHistory === 'function') renderBatchHistory();
}

function getWorkspaceFilteredMentors() {
  const showAllCourse = document.getElementById('ses-show-all-course').checked;
  const exactTag = `${activeBatch.course_name} :: ${activeBatch.stream_name}`;
  const activeMentors = allMentorsCache.filter(m => m.is_active);

  if (!showAllCourse) {
    return activeMentors.filter(m => Array.isArray(m.courses) && m.courses.includes(exactTag));
  }
  const seen = new Set();
  return activeMentors.filter(m => {
    if (!Array.isArray(m.courses) || !m.courses.includes(activeBatch.course_name)) return false;
    if (seen.has(m.name)) return false;
    seen.add(m.name);
    return true;
  });
}

function refreshWorkspaceMentors() {
  const list = getWorkspaceFilteredMentors();
  selectedMentorIds.forEach(id => {
    if (!list.some(m => m.id === id)) {
      const m = allMentorsCache.find(x => x.id === id);
      if (m) list.unshift(m);
    }
  });
  const showAll = document.getElementById('ses-show-all-course').checked;
  document.getElementById('ws-mentor-filter-label').textContent = showAll
    ? `All Mentors in ${activeBatch.course_name} (${list.length})`
    : `Mentors for ${activeBatch.course_name} → ${activeBatch.stream_name} (${list.length} mapped)`;
  renderMentorChips(list);
}

function renderMentorChips(mentorsList) {
  const container = document.getElementById('ws-mentors-chips');
  if (mentorsList.length === 0) {
    container.innerHTML = `<span class="text-xs text-slate-500">No active mentors mapped specifically to <b>${esc(activeBatch.course_name)} (${esc(activeBatch.stream_name)})</b>. Tick "Show all streams in this course" or add a mentor.</span>`;
    return;
  }
  container.innerHTML = mentorsList.map(m => {
    const active = selectedMentorIds.includes(m.id);
    return `
      <button type="button" onclick="toggleMentorSelect('${esc(m.id)}')"
        class="px-3 py-1.5 rounded-full text-xs font-medium border transition ${
          active ? 'bg-blue-900 text-white border-blue-900' : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
        }">${esc(m.name)}</button>`;
  }).join('');
}

function toggleMentorSelect(id) {
  if (selectedMentorIds.includes(id)) selectedMentorIds = selectedMentorIds.filter(x => x !== id);
  else selectedMentorIds.push(id);
  if (typeof sesStatusSync === 'function') setTimeout(() => sesStatusSync(false), 0);
  refreshWorkspaceMentors();
}

function toggleTbcState() {
  const isTbc = document.getElementById('ses-tbc').checked;
  const chips = document.getElementById('ws-mentors-chips');
  chips.style.opacity = isTbc ? '0.4' : '1';
  chips.style.pointerEvents = isTbc ? 'none' : 'auto';
}

// ==================== EDIT / RESCHEDULE A SESSION ====================
// mode: null = adding a new session; otherwise the session being edited.
function setSessionFormMode(session) {
  editingSessionId = session ? session.id : null;
  if (!session) sesOrig = null;
  if (typeof sesStatusSync === 'function') sesStatusSync();
  const title = document.getElementById('ses-form-title');
  const btn = document.getElementById('ses-submit-btn');
  const cancel = document.getElementById('ses-cancel-edit');
  const card = document.getElementById('ses-form-card');
  if (session) {
    title.textContent = `Editing ${session.session_no || 'session'}${session.session_name ? ' — ' + session.session_name : ''}`;
    btn.textContent = 'Save Changes';
    cancel.classList.remove('hidden');
    card.classList.add('ring-2', 'ring-amber-400');
  } else {
    title.textContent = 'Schedule Live Session (Stream-Filtered Mentors & Cross-Stream Clash Blocker)';
    btn.textContent = 'Add Session to Schedule';
    cancel.classList.add('hidden');
    card.classList.remove('ring-2', 'ring-amber-400');
  }
  renderSessionRows(effectiveBatchSessions(activeBatch, [...batchSessionsCache, ...wsMainSessions], { keepOnlyFor: true }));
}

// Sessions can be added/changed by whoever can edit the batch (database rule 010).
const canEditActiveBatch = () => typeof canEditBatchSessions !== 'function' || canEditBatchSessions(activeBatch);
const NO_SESSION_RIGHTS = 'You can only add or change sessions in batches you created or in your assigned courses. Ask a Team Lead or SuperAdmin.';
const sessionWriteError = err => /row-level security|permission/i.test(err?.message || '') ? NO_SESSION_RIGHTS : err?.message;

function startEditSession(id) {
  if (!canEditActiveBatch()) { alert(NO_SESSION_RIGHTS); return; }
  const s = batchSessionsCache.find(x => x.id === id);
  if (!s) return;
  document.getElementById('clash-alert-box').classList.add('hidden');
  document.getElementById('session-success-box').classList.add('hidden');
  document.getElementById('ses-date').value = s.session_date;
  document.getElementById('ses-start').value = String(s.start_time).slice(0, 5);
  document.getElementById('ses-end').value = String(s.end_time).slice(0, 5);
  document.getElementById('ses-tz').value = s.timezone || 'IST';
  document.getElementById('ses-no').value = s.session_no || '';
  document.getElementById('ses-name').value = s.session_name || '';
  document.getElementById('ses-status').value = statusLabel(s.confirmation_status);
  document.getElementById('ses-remarks').value = s.remarks || '';
  sesOrig = { start: sessionUtcRange(s.session_date, s.start_time, s.end_time, s.timezone || 'IST')[0], status: statusLabel(s.confirmation_status), date: s.session_date, time: String(s.start_time).slice(0, 5), end: String(s.end_time).slice(0, 5), tz: s.timezone || 'IST',
    needs: typeof chNeedsApproval === 'function' && chNeedsApproval(s), open: typeof chOpenFor === 'function' ? chOpenFor(s.id) : null,
    mentors: s.is_tbc ? [] : [...(s.mentor_ids || [])], tbc: !!s.is_tbc };
  document.getElementById('ses-cancel-reason').value = s.cancel_reason || '';
  sesStatusSync();
  const of = document.getElementById('ses-onlyfor'); if (of) of.value = s.only_for_batch || '';
  document.getElementById('ses-tbc').checked = !!s.is_tbc;
  selectedMentorIds = s.is_tbc ? [] : [...(s.mentor_ids || [])];
  toggleTbcState();
  setSessionFormMode(s);
  refreshWorkspaceMentors();
  document.getElementById('ses-form-card').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function cancelEditSession() {
  selectedMentorIds = [];
  document.getElementById('ses-name').value = '';
  document.getElementById('ses-remarks').value = '';
  document.getElementById('ses-tbc').checked = false;
  document.getElementById('ses-status').value = 'TBC';
  sesOrig = null;
  document.getElementById('ses-cancel-reason').value = '';
  sesStatusSync();
  document.getElementById('ses-no').value = `Session ${batchSessionsCache.filter(s => !s.only_for_batch).length + 1}`;
  const of = document.getElementById('ses-onlyfor'); if (of) of.value = '';
  document.getElementById('clash-alert-box').classList.add('hidden');
  toggleTbcState();
  setSessionFormMode(null);
  refreshWorkspaceMentors();
}

function fmtSlot(date, start, end, tz) {
  const [y, m, d] = String(date).split('-');
  return `${d}-${MONTHS[Number(m) - 1].slice(0, 3)}-${y} ${String(start).slice(0, 5)}–${String(end).slice(0, 5)} ${tz}`;
}

// ==================== ADD SESSION + CLASH CHECK ====================
document.getElementById('add-session-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const clashBox = document.getElementById('clash-alert-box');
  const okBox = document.getElementById('session-success-box');
  clashBox.classList.add('hidden');
  okBox.classList.add('hidden');

  const session_date = document.getElementById('ses-date').value;
  const start_time = document.getElementById('ses-start').value;
  const end_time = document.getElementById('ses-end').value;
  const timezone = document.getElementById('ses-tz').value;
  const is_tbc = document.getElementById('ses-tbc').checked;

  if (!is_tbc && selectedMentorIds.length > 0) {
    const selectedDoctors = selectedMentorIds
      .map(id => allMentorsCache.find(x => x.id === id)?.name.trim().toLowerCase())
      .filter(Boolean);
    const [newStart, newEnd] = sessionUtcRange(session_date, start_time, end_time, timezone);

    // Look one day either side, because a different timezone can shift a session across midnight.
    const { data: nearby, error: nearErr } = await db
      .from('live_sessions')
      .select('*, batches!live_sessions_batch_id_fkey(course_name, stream_name, batch_name)')
      .gte('session_date', addDays(session_date, -1))
      .lte('session_date', addDays(session_date, 1))
      .neq('confirmation_status', 'Cancelled')
      .eq('is_tbc', false);

    if (nearErr) {
      document.getElementById('clash-alert-msg').textContent = 'Could not check for clashes: ' + nearErr.message;
      clashBox.classList.remove('hidden');
      return;
    }

    for (const ex of (nearby || [])) {
      if (ex.id === editingSessionId) continue;
      const [exStart, exEnd] = sessionUtcRange(ex.session_date, ex.start_time, ex.end_time, ex.timezone);
      if (!(newStart < exEnd && newEnd > exStart)) continue;

      const clashed = [];
      (Array.isArray(ex.mentor_ids) ? ex.mentor_ids : []).forEach(exId => {
        const exM = allMentorsCache.find(x => x.id === exId);
        if (exM && selectedDoctors.includes(exM.name.trim().toLowerCase()) && !clashed.includes(exM.name)) clashed.push(exM.name);
      });

      if (clashed.length > 0) {
        document.getElementById('clash-alert-msg').textContent =
          `${clashed.join(', ')} is already booked for "${ex.session_name || ex.session_no}" in batch ${ex.batches?.batch_name} (${ex.batches?.course_name} / ${ex.batches?.stream_name} | ${ex.session_no}) on ${ex.session_date} from ${ex.start_time.slice(0,5)} to ${ex.end_time.slice(0,5)} ${ex.timezone}.`;
        clashBox.classList.remove('hidden');
        return;
      }
    }
  }

  const monthName = MONTHS[Number(session_date.split('-')[1]) - 1] || 'January';
  const fields = {
    session_date,
    session_month: monthName,
    start_time,
    end_time,
    timezone,
    session_no: document.getElementById('ses-no').value,
    session_name: document.getElementById('ses-name').value,
    mentor_ids: is_tbc ? [] : selectedMentorIds,
    is_tbc,
    confirmation_status: document.getElementById('ses-status').value,
    remarks: document.getElementById('ses-remarks').value
  };
  // Postponed / Preponed need the slot moved in that direction; Cancelled needs a reason (also enforced by the database).
  const stCheck = sesStatusProblem();
  if (stCheck) {
    document.getElementById('clash-alert-msg').textContent = stCheck;
    document.getElementById('clash-alert-box').classList.remove('hidden');
    return;
  }
  // Confirmed / schedule-sent session: a new slot or a cancellation is sent for approval (Team Lead → Manager);
  // everything else in the form is saved now.
  if (editingSessionId && sesNeedsRequest()) {
    if (sesOrig.open) { document.getElementById('clash-alert-msg').textContent = `A change for this session is already waiting for approval (${sesOrig.open.stage}). Withdraw it on Change Approvals to ask for a different one.`; clashBox.classList.remove('hidden'); return; }
    const cancel = fields.confirmation_status === 'Cancelled';
    const reason = document.getElementById('ses-cancel-reason').value.trim();
    if (!reason) { document.getElementById('clash-alert-msg').textContent = 'Please give a reason for the change.'; clashBox.classList.remove('hidden'); return; }
    const rest = { ...fields };
    ['session_date', 'session_month', 'start_time', 'end_time', 'timezone', 'confirmation_status', 'mentor_ids', 'is_tbc'].forEach(k => delete rest[k]);
    const { error: e1 } = await db.from('live_sessions').update(rest).eq('id', editingSessionId).select('id');
    if (e1) { document.getElementById('clash-alert-msg').textContent = sessionWriteError(e1); clashBox.classList.remove('hidden'); return; }
    const res = await chSubmitRequest(editingSessionId, { cancel, reason,
      ...(sesSlotChanged() ? { date: session_date, start: start_time, end: end_time, tz: timezone } : {}),
      ...(sesMentorChanged() ? { mentors: is_tbc ? [] : [...selectedMentorIds], mentorTbc: is_tbc } : {}) });
    if (res.error) { document.getElementById('clash-alert-msg').textContent = res.error; clashBox.classList.remove('hidden'); return; }
    const sid = editingSessionId;
    cancelEditSession();
    await openBatchWorkspace(activeBatch.id);
    if (typeof chToast === 'function') chToast(res.msg);
    const ok = document.getElementById('session-success-box');
    ok.textContent = res.msg; ok.classList.remove('hidden');
    if (typeof refreshNotifications === 'function') refreshNotifications();
    return;
  }
  if (fields.confirmation_status === 'Cancelled') {
    fields.cancel_reason = document.getElementById('ses-cancel-reason').value.trim();
    const note = `Cancelled: ${fields.cancel_reason}`;
    if (!fields.remarks.includes(note)) fields.remarks = [fields.remarks.trim(), note].filter(Boolean).join(' | ');
  }
  // "Only for" a clubbed batch (shown when other batches are clubbed into this one).
  if (!document.getElementById('ses-onlyfor-wrap').classList.contains('hidden')) fields.only_for_batch = document.getElementById('ses-onlyfor').value || null;

  let error;
  let message;
  if (editingSessionId) {
    const old = batchSessionsCache.find(x => x.id === editingSessionId);
    const oldSlot = old ? fmtSlot(old.session_date, old.start_time, old.end_time, old.timezone) : '';
    const newSlot = fmtSlot(session_date, start_time, end_time, timezone);
    const notes = [];
    if (old && oldSlot !== newSlot) notes.push(`Rescheduled from ${oldSlot}`);
    if (old) {
      const names = ids => (ids || []).map(id => allMentorsCache.find(m => m.id === id)?.name || 'Doctor').join(', ') || 'TBC';
      const before = old.is_tbc ? 'TBC' : names(old.mentor_ids);
      const after = is_tbc ? 'TBC' : names(selectedMentorIds);
      if (before !== after) notes.push(`Mentor changed from ${before}`);
    }
    // Keep a short history in Remarks, unless the note is already there.
    const extra = notes.filter(n => !fields.remarks.includes(n));
    if (extra.length) fields.remarks = [fields.remarks.trim(), ...extra].filter(Boolean).join(' | ');
    let saved;
    ({ data: saved, error } = await db.from('live_sessions').update(fields).eq('id', editingSessionId).select('id'));
    if (!error && !(saved || []).length) error = { message: NO_SESSION_RIGHTS };
    message = notes.length ? `Session updated. ${notes.join('. ')}.` : 'Session updated.';
  } else {
    const { count } = await db.from('live_sessions').select('*', { count: 'exact', head: true }).eq('batch_id', activeBatch.id);
    ({ error } = await db.from('live_sessions').insert([{ batch_id: activeBatch.id, sl_no: (count || 0) + 1, ...fields }]));
    message = 'Live session added successfully.';
  }

  if (error) {
    document.getElementById('clash-alert-msg').textContent = sessionWriteError(error);
    clashBox.classList.remove('hidden');
    return;
  }

  document.getElementById('ses-name').value = '';
  document.getElementById('ses-remarks').value = '';
  document.getElementById('ses-tbc').checked = false;
  toggleTbcState();
  await openBatchWorkspace(activeBatch.id);
  const ok = document.getElementById('session-success-box');
  ok.textContent = message;
  ok.classList.remove('hidden');
});

let wsMainSessions = [];
// Banner on the batch page explaining the clubbing.
function renderClubBanner() {
  const box = document.getElementById('ws-club');
  if (!box) return;
  const p = clubParentOf(activeBatch), kids = clubChildrenOf(activeBatch);
  if (p) {
    box.innerHTML = `🔗 <b>Clubbed with ${esc(p.batch_code || '')}</b> (${esc(p.batch_name)}) from <b>${esc(clubJoinLabel(activeBatch))}</b>.
      Sessions tagged <span class="club-tag is-only">Only for this batch</span> sit in the main timetable but only this intake attends them (e.g. its intro).
      Sessions marked <span class="club-tag">Shared</span> come from that main batch and are booked only once, so there are no mentor clashes. Change them in the main batch.
      Sessions you add here belong to this batch only. Session numbers below start from Session 1 for this intake.
      <button type="button" onclick="openBatchWorkspace('${esc(p.id)}')" class="ml-1 font-semibold underline">Open main batch →</button>`;
    box.classList.remove('hidden');
  } else if (kids.length) {
    box.innerHTML = `🔗 <b>Main batch.</b> These batches are clubbed with it and follow its sessions from their join date:
      ${kids.map(k => `<button type="button" onclick="openBatchWorkspace('${esc(k.id)}')" class="font-semibold underline">${esc(k.batch_code || k.batch_name)}</button> (from ${esc(fmtDMY(clubJoinDate(k)))})`).join(', ')}.
      Changes to sessions here show in those batches too.`;
    box.classList.remove('hidden');
  } else box.classList.add('hidden');
}

function renderSessionRows(sessions) {
  const tbody = document.getElementById('ws-sessions-tbody');
  if (sessions.length === 0) {
    tbody.innerHTML = `<tr><td colspan="12" class="py-8 text-center text-slate-500">No sessions scheduled yet. Add your first session above.</td></tr>`;
    return;
  }
  const clubbed = !!clubParentOf(activeBatch);
  // Main batch: what each shared session is called in the batches clubbed into it ("= Session 1 for SM-B-1116").
  const alsoFor = {};
  if (!clubbed) {
    const pool = [...batchSessionsCache, ...allSessionsCache.filter(x => !batchSessionsCache.some(y => y.id === x.id))];
    clubChildrenOf(activeBatch).forEach(k => effectiveBatchSessions(k, pool).forEach(x => {
      if (x._shared && !x._forUs) (alsoFor[x.id] = alsoFor[x.id] || []).push(`${x._no} for ${k.batch_code || k.batch_name}`);
    }));
  }
  tbody.innerHTML = sessions.map((s, idx) => {
    const shared = !!s._shared;
    let mNames = 'Unassigned';
    if (s.is_tbc) mNames = 'TBC';
    else if (Array.isArray(s.mentor_ids) && s.mentor_ids.length > 0) {
      mNames = s.mentor_ids.map(id => allMentorsCache.find(m => m.id === id)?.name || 'Doctor').join(', ');
    }
    return `
      <tr data-sid="${esc(s.id)}" class="${s.id === editingSessionId ? 'bg-amber-50' : shared ? 'club-row' : 'hover:bg-slate-50'}">
        <td class="py-3 px-4 font-mono text-xs">${esc(clubbed ? idx + 1 : s.sl_no)}</td>
        <td class="py-3 px-4 whitespace-nowrap">${esc(fmtDMY(s.session_date))}</td>
        <td class="py-3 px-4">${esc(s.session_month)}</td>
        <td class="py-3 px-4 whitespace-nowrap font-mono text-xs">${esc(s.start_time.slice(0,5))} - ${esc(s.end_time.slice(0,5))} ${esc(s.timezone)}</td>
        <td class="py-3 px-4 font-medium whitespace-nowrap">${esc(s._no ?? s.session_no)}${shared && s._forUs ? ` <span class="club-tag is-only" title="In ${esc(s._main.batch_code || '')}'s timetable, only for this batch">Only for this batch</span>`
          : shared ? ` <span class="club-tag" title="From main batch ${esc(s._main.batch_code || '')} (${esc(s.session_no)} there)">Shared</span>` : ''}${s._onlyFor ? ` <span class="club-tag is-only" title="Not on this batch's calendar, numbering or progress">Only for ${esc(s._onlyFor.batch_code || '')}</span>` : ''}
          ${alsoFor[s.id] ? `<div class="club-also">= ${alsoFor[s.id].map(esc).join(' · ')}</div>` : ''}
          ${(() => { const r = typeof chOpenFor === 'function' && chOpenFor(s.id); return r ? `<button type="button" onclick="showView('view-home'); switchHomeTab('approvals')" class="ch-under" title="${esc(chWhatText(r) + ' · waiting for the ' + r.stage + ' · Reason: ' + r.reason)}">⏳ Under approval<br><span class="font-normal">${r.kind === 'Cancel' ? 'Cancel' : r.kind === 'Mentor' ? 'Mentor change' : '→ ' + esc(fmtDMY(r.new_date))} · ${esc(r.stage)}</span></button>` : ''; })()}</td>
        <td class="py-3 px-4">${esc(s.session_name)}</td>
        <td class="py-3 px-4 font-medium text-blue-950">${esc(mNames)}</td>
        <td class="py-3 px-4">
          <select onchange="updateSessionStatus('${esc(s.id)}', this.value)" ${canEditActiveBatch() && !shared ? '' : `disabled title="${shared ? 'Change this in the main batch' : 'View only'}"`} class="text-xs font-semibold px-2.5 py-1 rounded-full border ${
            s.confirmation_status === 'Confirmed' ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-amber-50 text-amber-700 border-amber-200'
          }">
            ${STATUSES.map(st => { const noM = st !== statusLabel(s.confirmation_status) && NEEDS_MENTOR_STATUSES.includes(st) && !hasMentor(s); return `<option value="${esc(st)}" ${statusLabel(s.confirmation_status) === st ? 'selected' : ''} ${noM && st === 'Confirmed' ? 'disabled' : ''}>${esc(st)}${noM && st === 'Confirmed' ? ' (needs a mentor)' : ''}</option>`; }).join('')}
          </select>
        </td>
        <td class="py-3 px-4 text-center">${completedCell(s, shared)}</td>
        <td class="py-3 px-4">${typeof schedBadge === 'function' ? schedBadge(s) : ''}</td>
        <td class="py-3 px-4 text-xs text-slate-600">${esc(s.remarks || '-')}</td>
        <td class="py-3 px-4 text-right">
          ${shared ? `<button type="button" onclick="srchOpenSession('${esc(s.batch_id)}','${esc(s.id)}')" class="px-3 py-1.5 rounded-lg border border-violet-200 bg-violet-50 hover:bg-violet-100 text-violet-900 text-xs font-semibold whitespace-nowrap" title="Shared session: edit it in the main batch">Edit in ${esc(s._main.batch_code || 'main')} →</button>` :
          (canEditActiveBatch() ? `<button type="button" onclick="startEditSession('${esc(s.id)}')" class="px-3 py-1.5 rounded-lg border border-blue-200 bg-blue-50 hover:bg-blue-100 text-blue-900 text-xs font-semibold">
            ${s.id === editingSessionId ? 'Editing…' : 'Edit'}
          </button>` : '') +
          (typeof chNeedsApproval === 'function' && chNeedsApproval(s) && chCanRequest() && !isOffSession(s) && !chOpenFor(s.id)
            ? ` <button type="button" onclick="chOpenRequest('${esc(s.id)}')" title="Reschedule or cancel: needs approval" class="px-3 py-1.5 rounded-lg border border-violet-200 bg-violet-50 hover:bg-violet-100 text-violet-900 text-xs font-semibold whitespace-nowrap">⇄ Change</button>` : '') ||
          '<span class="text-[11px] text-slate-400">View only</span>'}
        </td>
      </tr>`;
  }).join('');
}

// "Only for" field of the session form: shown in a main batch that has batches clubbed into it.
function sesOnlyForSetup() {
  const wrap = document.getElementById('ses-onlyfor-wrap'), sel = document.getElementById('ses-onlyfor');
  if (!wrap || !sel) return;
  const kids = clubParentOf(activeBatch) ? [] : clubChildrenOf(activeBatch);
  wrap.classList.toggle('hidden', !kids.length);
  sel.innerHTML = `<option value="">Everyone in this timetable (${esc(activeBatch.batch_code || 'this batch')}${kids.length ? ' + clubbed batches from their join point' : ''})</option>` +
    kids.map(k => `<option value="${esc(k.id)}">Only for ${esc(k.batch_code || '')} · ${esc(k.batch_name)}</option>`).join('');
}

// "Completed" tick: anyone who can edit this batch's sessions, from the session date onwards.
function completedCell(s, shared) {
  const today = localDateStr();
  const by = s.is_completed && s.completed_by ? `Completed by ${staffNameOf(s.completed_by)}${s.completed_at ? ' on ' + fmtDMY(String(s.completed_at).slice(0, 10)) : ''}` : '';
  let why = '';
  if (shared) why = 'Tick this in the main batch';
  else if (!canEditActiveBatch()) why = 'View only';
  else if (isOffSession(s)) why = `This session is ${s.confirmation_status}`;
  else if (s.session_date > today) why = 'Can be ticked on or after the session date';
  return `<label class="inline-flex flex-col items-center gap-0.5 ${why ? 'cursor-not-allowed' : 'cursor-pointer'}" title="${esc(by || why || 'Tick when this session has been held')}">
    <input type="checkbox" class="h-4 w-4 accent-emerald-600" ${s.is_completed ? 'checked' : ''} ${why ? 'disabled' : ''}
      onchange="toggleSessionCompleted('${esc(s.id)}', this.checked, this)" aria-label="Completed: ${esc(s.session_no || '')}">
    ${s.is_completed ? '<span class="text-[10px] font-semibold text-emerald-700">Done</span>' : ''}</label>`;
}
function staffNameOf(id) {
  const u = (typeof staffCache !== 'undefined' ? staffCache : []).find(x => x.user_id === id);
  return u ? u.full_name : id;
}
async function toggleSessionCompleted(sessionId, done, el) {
  if (el) el.disabled = true;
  const { data, error } = await db.from('live_sessions').update({ is_completed: done }).eq('id', sessionId).select('id, is_completed, completed_at, completed_by');
  if (error || !(data || []).length) {
    alert(error ? 'Could not update: ' + sessionWriteError(error) : NO_SESSION_RIGHTS);
    if (el) { el.checked = !done; el.disabled = false; }
    return;
  }
  const row = (allSessionsCache || []).find(s => s.id === sessionId);
  if (row) Object.assign(row, data[0]);
  openBatchWorkspace(activeBatch.id);
}

async function updateSessionStatus(sessionId, newStatus) {
  const s = batchSessionsCache.find(x => x.id === sessionId);
  if (s && NEEDS_MENTOR_STATUSES.includes(newStatus) && !hasMentor(s) && statusLabel(s.confirmation_status) !== newStatus) {
    alert(NEEDS_MENTOR_MSG(newStatus));
    renderSessionRows(effectiveBatchSessions(activeBatch, [...batchSessionsCache, ...wsMainSessions], { keepOnlyFor: true }));
    return;
  }
  // Confirmed / schedule-sent sessions: moving or cancelling goes through the approval line.
  if (s && typeof chNeedsApproval === 'function' && chNeedsApproval(s) && (MOVED_STATUSES.includes(newStatus) || newStatus === 'Cancelled') && statusLabel(s.confirmation_status) !== newStatus) {
    renderSessionRows(effectiveBatchSessions(activeBatch, [...batchSessionsCache, ...wsMainSessions], { keepOnlyFor: true }));
    chOpenRequest(sessionId, newStatus === 'Cancelled');
    return;
  }
  // Moving a session needs its new date / time: open the edit form instead.
  if (MOVED_STATUSES.includes(newStatus) && s && statusLabel(s.confirmation_status) !== newStatus) {
    startEditSession(sessionId);
    const hint = document.getElementById('ses-status-hint');
    if (hint) { hint.textContent = `To mark it ${newStatus}, change the date or start time to the new ${newStatus === 'Postponed' ? 'later' : 'earlier'} slot; the status is set for you.`; hint.className = 'text-[11px] text-amber-800 font-semibold mt-1'; }
    renderSessionRows(effectiveBatchSessions(activeBatch, [...batchSessionsCache, ...wsMainSessions], { keepOnlyFor: true }));
    return;
  }
  const patch = { confirmation_status: newStatus };
  if (newStatus === 'Cancelled') {
    const reason = (window.prompt(`Reason for cancelling ${s ? s.session_no + ' (' + fmtDMY(s.session_date) + ')' : 'this session'}:`) || '').trim();
    if (!reason) { openBatchWorkspace(activeBatch.id); return; }
    patch.cancel_reason = reason;
    const note = `Cancelled: ${reason}`;
    patch.remarks = [String((s && s.remarks) || '').trim(), note].filter(Boolean).join(' | ');
  }
  const { data, error } = await db.from('live_sessions').update(patch).eq('id', sessionId).select('id');
  if (error || !(data || []).length) alert(error ? 'Could not change the status: ' + sessionWriteError(error) : NO_SESSION_RIGHTS);
  openBatchWorkspace(activeBatch.id);
}

// Role names as people read them.
function roleLabel(r) { return ROLE_NAMES[r] || r || ''; }

// ==================== SUPERADMIN ====================
function openModal(id) { document.getElementById(id).classList.remove('hidden'); }
function closeModal(id) { document.getElementById(id).classList.add('hidden'); }

// Manage Users lives in users-admin.js (User Management, Roles & Permissions, Access Audit Log).



// ---------- Confirmation Status rules in the session form ----------
// Postponed only when the start moves later, Preponed only when it moves earlier (changing the slot sets it for you);
// Cancelled needs a reason. New sessions can't start as Postponed / Preponed.
let sesOrig = null;   // the session being edited, as saved: { start (UTC minutes), status, date, time, tz }
function sesNewStart() {
  const d = document.getElementById('ses-date').value, t = document.getElementById('ses-start').value, tz = document.getElementById('ses-tz').value || 'IST';
  return d && t ? sessionUtcRange(d, t, t, tz)[0] : null;
}
function sesMoveDir() {
  if (!sesOrig) return 0;
  const n = sesNewStart();
  return n === null || n === sesOrig.start ? 0 : n > sesOrig.start ? 1 : -1;
}
// The form's change needs approval: the saved session needs it, and its slot moved or it's being cancelled.
function sesSlotChanged() {
  if (!sesOrig) return false;
  const v = id => document.getElementById(id).value;
  return v('ses-date') !== sesOrig.date || v('ses-start') !== sesOrig.time || v('ses-end') !== sesOrig.end || (v('ses-tz') || 'IST') !== sesOrig.tz;
}
function sesMentorChanged() {
  if (!sesOrig) return false;
  const tbc = document.getElementById('ses-tbc').checked;
  const now = tbc ? [] : [...selectedMentorIds].sort(), was = [...sesOrig.mentors].sort();
  return tbc !== sesOrig.tbc || now.join(',') !== was.join(',');
}
function sesNeedsRequest() {
  return !!(sesOrig && sesOrig.needs && (sesSlotChanged() || sesMentorChanged() || (document.getElementById('ses-status').value === 'Cancelled' && sesOrig.status !== 'Cancelled')));
}
function sesStatusProblem() {
  const st = document.getElementById('ses-status').value, dir = sesMoveDir();
  const changing = !sesOrig || st !== sesOrig.status;
  if (changing && st === 'Postponed' && dir !== 1) return sesOrig ? 'Postponed needs a new, later date or start time. Change the date or time to the new slot first.' : 'A new session can\'t be Postponed. Add it as TBC or Confirmed.';
  if (changing && st === 'Preponed' && dir !== -1) return sesOrig ? 'Preponed needs a new, earlier date or start time. Change the date or time to the new slot first.' : 'A new session can\'t be Preponed. Add it as TBC or Confirmed.';
  if (st === 'Cancelled' && !document.getElementById('ses-cancel-reason').value.trim()) return 'Please give a reason for cancelling this session.';
  if (NEEDS_MENTOR_STATUSES.includes(st) && (document.getElementById('ses-tbc').checked || !selectedMentorIds.length))
    return sesOrig && NEEDS_MENTOR_STATUSES.includes(sesOrig.status) && st === sesOrig.status
      ? `This session is ${st}, so it needs a mentor. Choose a mentor, or set the status to TBC first.` : NEEDS_MENTOR_MSG(st);
  return '';
}
function sesStatusSync(fromSlot) {
  const sel = document.getElementById('ses-status'), hint = document.getElementById('ses-status-hint');
  if (!sel) return;
  const dir = sesMoveDir();
  // Changing the slot picks Postponed / Preponed; moving it back restores the saved status.
  if (fromSlot && sesOrig && sel.value !== 'Cancelled') {
    if (dir === 1) sel.value = 'Postponed';
    else if (dir === -1) sel.value = 'Preponed';
    else if (MOVED_STATUSES.includes(sel.value) && sel.value !== sesOrig.status) sel.value = sesOrig.status;
  }
  [...sel.options].forEach(o => {
    const keep = sesOrig && o.value === sesOrig.status;
    o.disabled = !keep && ((o.value === 'Postponed' && dir !== 1) || (o.value === 'Preponed' && dir !== -1));
  });
  const needReq = sesNeedsRequest();
  document.getElementById('ses-cancel-wrap').classList.toggle('hidden', sel.value !== 'Cancelled' && !needReq);
  const lab = document.querySelector('label[for="ses-cancel-reason"]');
  if (lab) lab.textContent = sel.value === 'Cancelled' ? 'Reason for cancelling *' : 'Reason for the change *';
  const btn = document.getElementById('ses-submit-btn');
  if (btn && editingSessionId) btn.textContent = needReq ? (['Manager', 'SuperAdmin'].includes((currentUser || {}).role) ? 'Apply change' : 'Send for approval') : 'Save Changes';
  if (hint) {
    hint.className = 'text-[11px] text-slate-500 mt-1';
    hint.textContent = !sesOrig ? 'Postponed / Preponed: add the session first, then edit its date or time.'
      : dir === 1 ? `Moved later than ${fmtDMY(sesOrig.date)} ${sesOrig.time} ${sesOrig.tz} → Postponed. Mark Confirmed when the mentor agrees the new slot.`
      : dir === -1 ? `Moved earlier than ${fmtDMY(sesOrig.date)} ${sesOrig.time} ${sesOrig.tz} → Preponed. Mark Confirmed when the mentor agrees the new slot.`
      : 'To postpone or prepone, change the date or start time to the new slot.';
    if (sesOrig && sesOrig.open) { hint.textContent = `⏳ A ${sesOrig.open.kind === 'Cancel' ? 'cancellation' : 'reschedule'} is waiting for approval (${sesOrig.open.stage}). You can still edit other details.`; hint.className = 'text-[11px] text-violet-800 font-semibold mt-1'; }
    else if (needReq) { const role = (currentUser || {}).role;
      hint.textContent += ['Coordinator', 'TeamLead'].includes(role) ? ` Needs approval: ${role === 'Coordinator' ? 'Team Lead → Manager' : 'Manager'}. The session keeps its current slot until approved.`
        : ' This session is confirmed / its schedule was sent: your change is recorded as approved by you and sent to the Document Controller.'; }
  }
}
document.addEventListener('change', e => {
  const id = e.target && e.target.id;
  if (id === 'ses-date' || id === 'ses-start' || id === 'ses-tz') sesStatusSync(true);
  else if (id === 'ses-end' || id === 'ses-tbc') sesStatusSync(false);
  else if (id === 'ses-status') sesStatusSync(false);
});
