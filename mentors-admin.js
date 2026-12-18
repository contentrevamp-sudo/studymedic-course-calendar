// StudyMEDIC Course Calendar — mentor management
//   Add a newly onboarded mentor, edit a mentor's details, change status (resigned, inactive, left…),
//   and manage stream-wise eligibility, all from one mentor profile.
//
// Data shape: one `mentors` row per doctor per course stream (same mentor_code on every row).
//   Shared by the doctor : name, email, phone, weekly_max_hours  → saved on all of their rows
//   Per stream           : course/stream, designation (role), status
// Rows are never deleted: sessions point at them. A stream the doctor no longer handles is
// set to "Not eligible", and can be restored later.
// Only SuperAdmins and Team Leads can change mentors (the database enforces this too).

const MENTOR_STATUSES = [
  { v: 'Active', l: 'Active' }, { v: 'Inactive', l: 'Inactive' }, { v: 'Hold', l: 'On hold' },
  { v: 'Leave', l: 'On leave' }, { v: 'Resigned', l: 'Resigned' }, { v: 'Left organisation', l: 'Left organisation' }
];
const NOT_ELIGIBLE = 'Not eligible';
const MENTOR_ROLES = ['Course Director', 'Asst. Course Director', 'Mentor', 'Junior Mentor'];

registerModule({ key: 'mentors', name: 'Mentors', category: 'Mentor Hub', description: 'Mentor records: add new mentors, edit details, status and stream eligibility (from Mentor Directory)', actions: ['view', 'create', 'edit', 'delete'], sort: 70, tabs: ['mentors'] });
const canManageMentors = () => can('mentors', 'edit');
const mentorStatusLabel = v => v === NOT_ELIGIBLE ? 'Not eligible' : ((MENTOR_STATUSES.find(s => s.v === v) || {}).l || v || 'Active');
function mentorStatusClass(v) {
  if (v === 'Active') return 'bg-emerald-50 text-emerald-700 border-emerald-200';
  if (v === 'Hold' || v === 'Leave') return 'bg-amber-50 text-amber-800 border-amber-200';
  if (v === 'Resigned' || v === 'Left organisation') return 'bg-red-50 text-red-700 border-red-200';
  return 'bg-slate-100 text-slate-600 border-slate-200';
}
const mentorStatusChip = v => `<span class="inline-block text-[11px] font-semibold px-2 py-0.5 rounded-full border ${mentorStatusClass(v)}">${esc(mentorStatusLabel(v))}</span>`;

const doctorRows = code => allMentorsCache.filter(m => m.mentor_code === code);
const normName = n => String(n || '').toLowerCase().replace(/^\s*(dr|prof|mr|mrs|ms)\.?\s+/, '').replace(/[^a-z0-9]/g, '');
const streamPair = m => extractMentorCourseStream(m);
const pairKey = (c, s) => `${String(c).trim().toLowerCase()} :: ${String(s).trim().toLowerCase()}`;

// Overall status of a doctor: the status shared by all eligible streams, or "Mixed".
function doctorStatus(rows) {
  const st = [...new Set(rows.filter(r => r.status !== NOT_ELIGIBLE).map(r => r.status || 'Active'))];
  if (!st.length) return NOT_ELIGIBLE;
  return st.length === 1 ? st[0] : 'Mixed';
}

// Every course and stream already used by the course list or the mentor data.
function knownCourseStreams() {
  const map = new Map();
  const add = (c, s) => { if (!c || c === '-') return; if (!map.has(c)) map.set(c, new Set()); if (s && s !== '-') map.get(c).add(s); };
  Object.entries(COURSE_STREAMS_MAP || {}).forEach(([c, ss]) => { add(c); (ss || []).forEach(s => add(c, s)); });
  allMentorsCache.forEach(m => { const { course, stream } = streamPair(m); add(course, stream); });
  return map;
}
function streamIsKnown(course, stream) {
  const map = knownCourseStreams();
  const c = [...map.keys()].find(k => k.toLowerCase() === String(course).trim().toLowerCase());
  return !!c && [...map.get(c)].some(s => s.toLowerCase() === String(stream).trim().toLowerCase());
}
// Use the existing spelling when the typed name matches one ignoring case.
function canonicalCourse(course) {
  const t = String(course).trim();
  return [...knownCourseStreams().keys()].find(k => k.toLowerCase() === t.toLowerCase()) || t;
}
function canonicalStream(course, stream) {
  const t = String(stream).trim();
  const set = knownCourseStreams().get(canonicalCourse(course));
  return (set && [...set].find(s => s.toLowerCase() === t.toLowerCase())) || t;
}

// Reload mentors and redraw everything that uses them: Mentors tab, Calendar, Report,
// Streams tab, and the mentor picker on an open batch page.
async function reloadMentors() {
  const { data, error } = await db.from('mentors').select('*').order('mentor_code', { ascending: true });
  if (error) { alert('Could not reload mentors: ' + error.message); return; }
  allMentorsCache = data || [];
  refreshMentorCourseFilter();
  renderMentorOccupancyTable();
  if (typeof activeHomeTab !== 'undefined' && activeHomeTab === 'mentordir' && typeof renderMentorDirectory === 'function') renderMentorDirectory();
  const home = document.getElementById('view-home');
  if (home && !home.classList.contains('hidden') && ['calendar', 'report', 'streams'].includes(activeHomeTab)) renderExtraTab(activeHomeTab);
  const ws = document.getElementById('view-batch-workspace');
  if (ws && !ws.classList.contains('hidden') && typeof activeBatch !== 'undefined' && activeBatch) refreshWorkspaceMentors();
}

// ---------- the profile / add-mentor window ----------
const mState = { mode: 'edit', code: null, msg: '', err: '', upcoming: null, upcomingFor: '', dup: [], dupOk: false, draft: null, busy: false };

function mentorDatalists() {
  const map = knownCourseStreams();
  const courses = [...map.keys()].sort((a, b) => a.localeCompare(b));
  return `<datalist id="mm-course-list">${courses.map(c => `<option value="${esc(c)}"></option>`).join('')}</datalist>
    <datalist id="mm-role-list">${MENTOR_ROLES.map(r => `<option value="${esc(r)}"></option>`).join('')}</datalist>`;
}
function streamOptions(course) {
  const set = knownCourseStreams().get(canonicalCourse(course));
  return set ? [...set].sort((a, b) => a.localeCompare(b)).map(s => `<option value="${esc(s)}"></option>`).join('') : '';
}
function mmUpdateStreamList(courseInput, listId) {
  const dl = document.getElementById(listId);
  if (dl) dl.innerHTML = streamOptions(courseInput.value);
}

function openMentorModal() { document.getElementById('modal-mentor').classList.remove('hidden'); }
function closeMentorModal() { document.getElementById('modal-mentor').classList.add('hidden'); mState.upcoming = null; }

function openNewMentor() {
  if (!can('mentors', 'create')) return alert('You do not have permission to add mentors.');
  Object.assign(mState, { mode: 'new', code: null, msg: '', err: '', upcoming: null, dup: [], dupOk: false, busy: false,
    draft: { name: '', email: '', phone: '', hours: 15, rows: [{ course: '', stream: '', role: 'Mentor' }] } });
  renderMentorModal();
  openMentorModal();
}

function openMentorProfile(code) {
  Object.assign(mState, { mode: 'edit', code, msg: '', err: '', upcoming: null, dup: [], dupOk: false, busy: false, draft: null });
  renderMentorModal();
  openMentorModal();
}

const mmInput = 'w-full border border-slate-300 rounded-lg px-2.5 py-1.5 text-sm bg-white';
const mmLabel = 'block text-[11px] font-semibold text-slate-600 mb-1';

function renderMentorModal() {
  const body = document.getElementById('mentor-modal-body');
  if (!body) return;
  body.innerHTML = mState.mode === 'new' ? newMentorHtml() : profileHtml();
}

function msgHtml() {
  return `${mState.err ? `<div class="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">${esc(mState.err)}</div>` : ''}
          ${mState.msg ? `<div class="text-sm text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2">${esc(mState.msg)}</div>` : ''}`;
}

// ----- Add new mentor -----
function dupBoxHtml() {
  return mState.dup.length ? `
    <div class="bg-amber-50 border border-amber-200 rounded-lg p-3 text-sm space-y-2">
      <p class="font-semibold text-amber-900">This mentor may already be in the database:</p>
      ${mState.dup.map(x => `
        <div class="flex flex-wrap items-center justify-between gap-2 bg-white rounded-lg border border-amber-100 px-3 py-2">
          <div><b>${esc(x.name)}</b> <span class="text-xs text-slate-500">${esc(x.code)}${x.email ? ' · ' + esc(x.email) : ''}</span>
            <div class="text-xs text-slate-600">${esc(x.streams)}</div></div>
          <button type="button" onclick="openMentorProfile('${esc(x.code)}')" class="px-3 py-1.5 bg-blue-900 hover:bg-blue-800 text-white text-xs font-semibold rounded-lg">Open profile to add a stream</button>
        </div>`).join('')}
      <label class="flex items-center gap-2 text-xs text-amber-900"><input type="checkbox" ${mState.dupOk ? 'checked' : ''} onchange="mState.dupOk = this.checked"> This is a different person — create a new mentor anyway</label>
    </div>` : '';
}

function newMentorHtml() {
  const d = mState.draft;
  return `
    <div class="flex items-start justify-between border-b pb-3">
      <div><h2 class="text-lg font-bold text-slate-900">Add New Mentor</h2>
        <p class="text-xs text-slate-500">For a newly onboarded doctor. If the doctor is already in the database, open their profile and add the stream there instead.</p></div>
      <button type="button" onclick="closeMentorModal()" class="text-slate-500 font-bold px-2">✕</button>
    </div>
    ${mentorDatalists()}
    ${msgHtml()}
    <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
      <label class="${mmLabel}">Full name *<input id="nm-name" value="${esc(d.name)}" oninput="mState.draft.name = this.value" onblur="nmCheckDuplicates()" placeholder="Dr. Firstname Lastname" class="${mmInput} mt-1"></label>
      <label class="${mmLabel}">Email<input id="nm-email" type="email" value="${esc(d.email)}" oninput="mState.draft.email = this.value" onblur="nmCheckDuplicates()" placeholder="name@example.com" class="${mmInput} mt-1"></label>
      <label class="${mmLabel}">Phone<input id="nm-phone" value="${esc(d.phone)}" oninput="mState.draft.phone = this.value" class="${mmInput} mt-1"></label>
      <label class="${mmLabel}">Max teaching hours per week<input id="nm-hours" type="number" min="1" max="80" step="0.5" value="${esc(d.hours)}" oninput="mState.draft.hours = this.value" class="${mmInput} mt-1"></label>
    </div>
    <div id="nm-dup">${dupBoxHtml()}</div>
    <div class="space-y-2">
      <div class="flex items-center justify-between">
        <h3 class="text-sm font-bold text-slate-800">Eligible streams *</h3>
        <button type="button" onclick="nmAddRow()" class="text-xs font-semibold text-blue-800 hover:underline">+ Add another stream</button>
      </div>
      <p class="text-[11px] text-slate-500">Course and stream must be spelled exactly as on the batches, or the mentor won't be offered for them. Pick from the suggestions where possible.</p>
      ${d.rows.map((r, i) => `
        <div class="grid grid-cols-1 sm:grid-cols-[1fr_1.3fr_1fr_auto] gap-2 items-end bg-slate-50 rounded-lg p-2">
          <label class="${mmLabel}">Course<input list="mm-course-list" value="${esc(r.course)}" oninput="mState.draft.rows[${i}].course = this.value; mmUpdateStreamList(this, 'nm-sl-${i}')" class="${mmInput}"></label>
          <label class="${mmLabel}">Stream<input list="nm-sl-${i}" value="${esc(r.stream)}" oninput="mState.draft.rows[${i}].stream = this.value" class="${mmInput}"><datalist id="nm-sl-${i}">${streamOptions(r.course)}</datalist></label>
          <label class="${mmLabel}">Role in this stream<input list="mm-role-list" value="${esc(r.role)}" oninput="mState.draft.rows[${i}].role = this.value" class="${mmInput}"></label>
          <button type="button" onclick="nmRemoveRow(${i})" ${d.rows.length === 1 ? 'disabled' : ''} class="h-9 px-3 text-xs font-semibold rounded-lg border border-slate-300 text-slate-600 hover:bg-white disabled:opacity-40">Remove</button>
        </div>`).join('')}
    </div>
    <div class="flex justify-end gap-2 pt-2 border-t">
      <button type="button" onclick="closeMentorModal()" class="px-4 py-2 rounded-lg border border-slate-300 text-sm font-semibold text-slate-700">Cancel</button>
      <button type="button" onclick="nmSave()" ${mState.busy ? 'disabled' : ''} class="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-bold disabled:opacity-50">${mState.busy ? 'Saving…' : 'Add Mentor'}</button>
    </div>`;
}

function nmAddRow() {
  const last = mState.draft.rows[mState.draft.rows.length - 1] || {};
  mState.draft.rows.push({ course: last.course || '', stream: '', role: last.role || 'Mentor' });
  renderMentorModal();
}
function nmRemoveRow(i) { mState.draft.rows.splice(i, 1); renderMentorModal(); }

function findDuplicateDoctors(name, email, exceptCode) {
  const n = normName(name), e = String(email || '').trim().toLowerCase();
  const byCode = new Map();
  allMentorsCache.forEach(m => {
    if (m.mentor_code === exceptCode) return;
    const hit = (n && normName(m.name) === n) || (e && String(m.email || '').toLowerCase() === e);
    if (!hit) return;
    if (!byCode.has(m.mentor_code)) byCode.set(m.mentor_code, { code: m.mentor_code, name: m.name, email: m.email, list: [] });
    const { course, stream } = streamPair(m);
    byCode.get(m.mentor_code).list.push(`${course} / ${stream}${m.status !== 'Active' ? ` (${mentorStatusLabel(m.status)})` : ''}`);
  });
  return [...byCode.values()].map(x => ({ ...x, streams: x.list.join(', ') }));
}

function nmCheckDuplicates() {
  const d = mState.draft;
  const before = mState.dup.map(x => x.code).join();
  mState.dup = findDuplicateDoctors(d.name, d.email);
  if (mState.dup.map(x => x.code).join() !== before) {
    mState.dupOk = false;
    const box = document.getElementById('nm-dup');   // update only the warning, so typing in other boxes isn't lost
    if (box) box.innerHTML = dupBoxHtml();
  }
}

async function nmSave() {
  const d = mState.draft;
  mState.err = ''; mState.msg = '';
  const name = d.name.trim().replace(/\s+/g, ' ');
  const hours = Number(d.hours);
  if (!name) { mState.err = 'Please type the mentor\'s full name.'; return renderMentorModal(); }
  if (d.email.trim() && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(d.email.trim())) { mState.err = 'The email address doesn\'t look right.'; return renderMentorModal(); }
  if (!(hours > 0 && hours <= 80)) { mState.err = 'Max teaching hours per week must be between 1 and 80.'; return renderMentorModal(); }
  const rows = d.rows.filter(r => r.course.trim() || r.stream.trim());
  if (!rows.length) { mState.err = 'Add at least one eligible stream.'; return renderMentorModal(); }
  if (rows.some(r => !r.course.trim() || !r.stream.trim())) { mState.err = 'Every stream row needs both a course and a stream.'; return renderMentorModal(); }
  const seen = new Set();
  for (const r of rows) {
    const k = pairKey(r.course, r.stream);
    if (seen.has(k)) { mState.err = `${r.course} / ${r.stream} is listed twice.`; return renderMentorModal(); }
    seen.add(k);
  }
  mState.dup = findDuplicateDoctors(name, d.email);
  if (mState.dup.length && !mState.dupOk) {
    mState.err = 'A mentor with this name or email already exists. Open their profile to add a stream, or tick the box if this is a different person.';
    return renderMentorModal();
  }
  const unknown = rows.filter(r => !streamIsKnown(r.course, r.stream));
  if (unknown.length && !confirm(`These course/stream names aren't used by any batch or mentor yet:\n\n${unknown.map(r => `• ${r.course.trim()} / ${r.stream.trim()}`).join('\n')}\n\nBatches only find a mentor when the spelling matches exactly. Save anyway?`)) return;

  mState.busy = true; renderMentorModal();
  const { data: code, error: codeErr } = await db.rpc('next_mentor_code');
  if (codeErr || !code) { mState.busy = false; mState.err = 'Could not create a mentor code: ' + (codeErr ? codeErr.message : 'no code returned'); return renderMentorModal(); }
  const records = rows.map(r => {
    const c = canonicalCourse(r.course), s = canonicalStream(c, r.stream);
    return { mentor_code: code, name, email: d.email.trim() || null, phone: d.phone.trim() || null, weekly_max_hours: hours,
             designation: r.role.trim() || null, courses: [c, `${c} :: ${s}`], status: 'Active' };
  });
  const { error } = await db.from('mentors').insert(records);
  mState.busy = false;
  if (error) { mState.err = 'Could not save: ' + error.message; return renderMentorModal(); }
  await reloadMentors();
  Object.assign(mState, { mode: 'edit', code, draft: null, dup: [], err: '', msg: `${name} added as ${code} with ${records.length} stream${records.length > 1 ? 's' : ''}. They can now be picked for sessions in ${records.length > 1 ? 'those streams' : 'that stream'}.` });
  renderMentorModal();
}

// ----- Profile: details, status, streams -----
function profileHtml() {
  const rows = doctorRows(mState.code);
  if (!rows.length) return `<div class="flex justify-between"><p class="text-sm">Mentor not found.</p><button type="button" onclick="closeMentorModal()" class="font-bold px-2">✕</button></div>`;
  const first = rows[0];
  const manage = canManageMentors();
  const overall = doctorStatus(rows);
  const live = s => !isOffSession(s) && !s.is_tbc && Array.isArray(s.mentor_ids);
  const today = localDateStr();
  const sorted = [...rows].sort((a, b) => (a.status === NOT_ELIGIBLE) - (b.status === NOT_ELIGIBLE) || String(a.courses[1]).localeCompare(String(b.courses[1])));
  const dis = manage ? '' : 'disabled';
  const eligibleCount = rows.filter(r => r.status !== NOT_ELIGIBLE).length;

  const upcomingBox = mState.upcoming ? (mState.upcoming.length ? `
    <div class="bg-amber-50 border border-amber-200 rounded-lg p-3 space-y-2">
      <p class="text-sm font-semibold text-amber-900">${esc(mState.upcomingFor)} still has ${mState.upcoming.length} upcoming session${mState.upcoming.length > 1 ? 's' : ''}. Reassign ${mState.upcoming.length > 1 ? 'them' : 'it'} to another mentor:</p>
      ${mState.upcoming.map(s => { const b = allBatchesCache.find(x => x.id === s.batch_id); return `
        <div class="flex flex-wrap items-center justify-between gap-2 bg-white rounded-lg border border-amber-100 px-3 py-2 text-xs">
          <span><b>${esc(fmtSlot(s.session_date, s.start_time, s.end_time, s.timezone))}</b> · ${esc(s.session_no || '')} ${esc(s.session_name || '')} · ${esc(b ? (b.batch_code || b.batch_name) : 'batch')}</span>
          <button type="button" onclick="closeMentorModal(); calOpenSession('${esc(s.batch_id)}', '${esc(s.id)}')" class="px-2.5 py-1 bg-blue-900 hover:bg-blue-800 text-white font-semibold rounded-lg">Open / Edit</button>
        </div>`; }).join('')}
    </div>` : `<div class="text-xs text-slate-600 bg-slate-50 rounded-lg px-3 py-2">No upcoming sessions are booked with ${esc(mState.upcomingFor)}.</div>`) : '';

  return `
    <div class="flex items-start justify-between border-b pb-3 gap-3">
      <div>
        <h2 class="text-lg font-bold text-slate-900">${esc(first.name)} <span class="text-xs font-mono text-slate-500 align-middle">${esc(first.mentor_code)}</span></h2>
        <p class="text-xs text-slate-500 mt-0.5">${overall === 'Mixed' ? '<span class="inline-block text-[11px] font-semibold px-2 py-0.5 rounded-full border bg-slate-100 text-slate-700 border-slate-200">Mixed status</span>' : mentorStatusChip(overall)}
          · eligible for ${eligibleCount} stream${eligibleCount === 1 ? '' : 's'}${manage ? '' : ' · view only (SuperAdmins and Team Leads can edit)'}</p>
      </div>
      <button type="button" onclick="closeMentorModal()" class="text-slate-500 font-bold px-2">✕</button>
    </div>
    ${mentorDatalists()}
    ${msgHtml()}
    ${upcomingBox}

    <section class="space-y-2">
      <h3 class="text-sm font-bold text-slate-800">Details <span class="font-normal text-[11px] text-slate-500">(saved on all of this mentor's streams)</span></h3>
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <label class="${mmLabel}">Full name<input id="mp-name" value="${esc(first.name)}" ${dis} class="${mmInput} mt-1"></label>
        <label class="${mmLabel}">Email<input id="mp-email" type="email" value="${esc(first.email || '')}" ${dis} class="${mmInput} mt-1"></label>
        <label class="${mmLabel}">Phone<input id="mp-phone" value="${esc(first.phone || '')}" ${dis} class="${mmInput} mt-1"></label>
        <label class="${mmLabel}">Max teaching hours per week<input id="mp-hours" type="number" min="1" max="80" step="0.5" value="${esc(first.weekly_max_hours || 15)}" ${dis} class="${mmInput} mt-1"></label>
      </div>
      ${manage ? `<div class="text-right"><button type="button" onclick="mpSaveDetails()" class="px-4 py-2 bg-blue-900 hover:bg-blue-800 text-white text-sm font-semibold rounded-lg">Save details</button></div>` : ''}
    </section>

    ${manage ? `
    <section class="space-y-2 border-t pt-3">
      <h3 class="text-sm font-bold text-slate-800">Status for all streams</h3>
      <p class="text-[11px] text-slate-500">Use this when the mentor resigns, leaves the organisation, goes on leave or comes back. Only <b>Active</b> mentors are offered when booking sessions. Past sessions keep their mentor.</p>
      <div class="flex flex-wrap gap-2 items-center">
        <select id="mp-status-all" class="border border-slate-300 rounded-lg px-2.5 py-1.5 text-sm bg-white">
          ${MENTOR_STATUSES.map(s => `<option value="${esc(s.v)}" ${s.v === overall ? 'selected' : ''}>${esc(s.l)}</option>`).join('')}
        </select>
        <button type="button" onclick="mpSetStatusAll()" ${eligibleCount ? '' : 'disabled'} class="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-white text-sm font-semibold rounded-lg disabled:opacity-40">Apply to all ${eligibleCount} eligible stream${eligibleCount === 1 ? '' : 's'}</button>
      </div>
    </section>` : ''}

    <section class="space-y-2 border-t pt-3">
      <h3 class="text-sm font-bold text-slate-800">Streams & eligibility</h3>
      <p class="text-[11px] text-slate-500">Role and status can differ by stream and save as soon as you change them. To stop a mentor taking a stream, set it to <b>Not eligible</b>; set it back to Active to restore it.</p>
      <div class="overflow-x-auto">
        <table class="w-full text-left border-collapse text-sm">
          <thead><tr class="bg-slate-100 text-slate-700 text-xs uppercase border-b border-slate-200">
            <th class="px-3 py-2">Course</th><th class="px-3 py-2">Stream</th><th class="px-3 py-2">Role</th><th class="px-3 py-2">Status</th><th class="px-3 py-2">Sessions</th>
          </tr></thead>
          <tbody>${sorted.map(r => {
            const { course, stream } = streamPair(r);
            const ses = allSessionsCache.filter(s => live(s) && s.mentor_ids.includes(r.id));
            const up = ses.filter(s => s.session_date >= today).length;
            const ne = r.status === NOT_ELIGIBLE;
            return `<tr class="border-b border-slate-100 ${ne ? 'opacity-60' : ''}">
              <td class="px-3 py-2 font-semibold text-blue-900 text-xs">${esc(course)}</td>
              <td class="px-3 py-2 text-xs">${esc(stream)}</td>
              <td class="px-3 py-2">${manage ? `<input list="mm-role-list" value="${esc(r.designation || '')}" onchange="mpSaveRow('${esc(r.id)}', 'designation', this.value)" class="border border-slate-300 rounded-lg px-2 py-1 text-xs w-40 bg-white">` : esc(r.designation || '-')}</td>
              <td class="px-3 py-2">${manage ? `<select onchange="mpSaveRow('${esc(r.id)}', 'status', this.value)" class="border rounded-lg px-2 py-1 text-xs ${mentorStatusClass(r.status)}">
                  ${[...MENTOR_STATUSES, { v: NOT_ELIGIBLE, l: 'Not eligible' }].map(s => `<option value="${esc(s.v)}" ${s.v === r.status ? 'selected' : ''}>${esc(s.l)}</option>`).join('')}</select>` : mentorStatusChip(r.status)}</td>
              <td class="px-3 py-2 text-xs text-slate-600 whitespace-nowrap">${ses.length} total${up ? ` · <b>${up} upcoming</b>` : ''}</td>
            </tr>`; }).join('')}</tbody>
        </table>
      </div>
    </section>

    ${manage ? `
    <section class="space-y-2 border-t pt-3">
      <h3 class="text-sm font-bold text-slate-800">Add an eligible stream</h3>
      <p class="text-[11px] text-slate-500">For an existing mentor who can now take another stream. No new profile is needed.</p>
      <div class="grid grid-cols-1 sm:grid-cols-[1fr_1.3fr_1fr_auto] gap-2 items-end">
        <label class="${mmLabel}">Course<input id="mp-add-course" list="mm-course-list" oninput="mmUpdateStreamList(this, 'mp-add-sl')" class="${mmInput}"></label>
        <label class="${mmLabel}">Stream<input id="mp-add-stream" list="mp-add-sl" class="${mmInput}"><datalist id="mp-add-sl"></datalist></label>
        <label class="${mmLabel}">Role<input id="mp-add-role" list="mm-role-list" value="Mentor" class="${mmInput}"></label>
        <button type="button" onclick="mpAddStream()" class="h-9 px-4 bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-bold rounded-lg">+ Add stream</button>
      </div>
    </section>` : ''}`;
}

function mpDone(msg) { mState.err = ''; mState.msg = msg; }
function mpFail(msg) { mState.msg = ''; mState.err = msg; }

async function mpSaveDetails() {
  const code = mState.code;
  const name = document.getElementById('mp-name').value.trim().replace(/\s+/g, ' ');
  const email = document.getElementById('mp-email').value.trim();
  const phone = document.getElementById('mp-phone').value.trim();
  const hours = Number(document.getElementById('mp-hours').value);
  if (!name) { mpFail('The name can\'t be empty.'); return renderMentorModal(); }
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { mpFail('The email address doesn\'t look right.'); return renderMentorModal(); }
  if (!(hours > 0 && hours <= 80)) { mpFail('Max teaching hours per week must be between 1 and 80.'); return renderMentorModal(); }
  const dup = findDuplicateDoctors(name, email, code);
  if (dup.length && !confirm(`Another mentor already has this name or email:\n\n${dup.map(x => `• ${x.name} (${x.code})`).join('\n')}\n\nSave anyway?`)) return;
  const { error } = await db.from('mentors').update({ name, email: email || null, phone: phone || null, weekly_max_hours: hours }).eq('mentor_code', code);
  if (error) { mpFail('Could not save: ' + error.message); return renderMentorModal(); }
  await reloadMentors();
  mpDone('Details saved on all of this mentor\'s streams.');
  renderMentorModal();
}

// After a mentor (or one stream) stops being Active, list their upcoming sessions so they can be reassigned.
async function mpCheckUpcoming(ids, who) {
  if (!ids.length) { mState.upcoming = null; return; }
  const { data, error } = await db.from('live_sessions')
    .select('id, batch_id, session_date, start_time, end_time, timezone, session_no, session_name, confirmation_status, mentor_ids')
    .overlaps('mentor_ids', ids).gte('session_date', localDateStr()).neq('confirmation_status', 'Cancelled')
    .order('session_date', { ascending: true });
  mState.upcoming = error ? null : (data || []);
  mState.upcomingFor = who;
}

async function mpSetStatusAll() {
  const code = mState.code;
  const status = document.getElementById('mp-status-all').value;
  const rows = doctorRows(code).filter(r => r.status !== NOT_ELIGIBLE);
  const name = rows[0] ? rows[0].name : code;
  if (status !== 'Active' && !confirm(`Mark ${name} as "${mentorStatusLabel(status)}" in all ${rows.length} eligible stream${rows.length === 1 ? '' : 's'}?\n\nThey will no longer be offered when booking new sessions. Past sessions keep their mentor.`)) return;
  const { error } = await db.from('mentors').update({ status }).eq('mentor_code', code).neq('status', NOT_ELIGIBLE);
  if (error) { mpFail('Could not change the status: ' + error.message); return renderMentorModal(); }
  await reloadMentors();
  mpDone(`${name} is now "${mentorStatusLabel(status)}" in all eligible streams.`);
  if (status !== 'Active') await mpCheckUpcoming(rows.map(r => r.id), name); else mState.upcoming = null;
  renderMentorModal();
}

async function mpSaveRow(id, field, value) {
  const row = allMentorsCache.find(m => m.id === id);
  if (!row) return;
  const { course, stream } = streamPair(row);
  if (field === 'status' && value === NOT_ELIGIBLE &&
      !confirm(`Remove ${row.name}'s eligibility for ${course} / ${stream}?\n\nThey won't be offered for this stream any more. Past sessions keep their mentor, and you can set it back to Active later.`)) {
    return renderMentorModal();
  }
  const { error } = await db.from('mentors').update({ [field]: field === 'designation' ? (value.trim() || null) : value }).eq('id', id);
  if (error) { mpFail('Could not save: ' + error.message); return renderMentorModal(); }
  await reloadMentors();
  mpDone(field === 'status' ? `${course} / ${stream}: now ${mentorStatusLabel(value)}.` : `${course} / ${stream}: role saved.`);
  if (field === 'status' && value !== 'Active') await mpCheckUpcoming([id], `${row.name} (${course} / ${stream})`);
  else mState.upcoming = null;
  renderMentorModal();
}

async function mpAddStream() {
  const code = mState.code;
  const rows = doctorRows(code);
  const courseIn = document.getElementById('mp-add-course').value.trim();
  const streamIn = document.getElementById('mp-add-stream').value.trim();
  const role = document.getElementById('mp-add-role').value.trim();
  if (!courseIn || !streamIn) { mpFail('Choose both a course and a stream.'); return renderMentorModal(); }
  const c = canonicalCourse(courseIn), s = canonicalStream(c, streamIn);
  const existing = rows.find(r => pairKey(...Object.values(streamPair(r))) === pairKey(c, s));
  if (existing) {
    if (existing.status === 'Active') { mpFail(`${rows[0].name} is already eligible for ${c} / ${s}.`); return renderMentorModal(); }
    const { error } = await db.from('mentors').update({ status: 'Active', designation: role || existing.designation }).eq('id', existing.id);
    if (error) { mpFail('Could not save: ' + error.message); return renderMentorModal(); }
    await reloadMentors();
    mpDone(`${c} / ${s} restored and set to Active.`);
    mState.upcoming = null;
    return renderMentorModal();
  }
  if (!streamIsKnown(c, s) && !confirm(`"${c} / ${s}" isn't used by any batch or mentor yet.\n\nBatches only find a mentor when the spelling matches exactly. Add it anyway?`)) return;
  const f = rows[0];
  const { error } = await db.from('mentors').insert([{ mentor_code: code, name: f.name, email: f.email, phone: f.phone,
    weekly_max_hours: f.weekly_max_hours, designation: role || null, courses: [c, `${c} :: ${s}`], status: 'Active' }]);
  if (error) { mpFail('Could not add the stream: ' + error.message); return renderMentorModal(); }
  await reloadMentors();
  mpDone(`${f.name} can now take ${c} / ${s}.`);
  mState.upcoming = null;
  renderMentorModal();
}
