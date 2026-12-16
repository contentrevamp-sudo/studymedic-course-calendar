// StudyMEDIC Course Calendar — edit an existing batch
// Opens from "Edit batch" on the batch page or "Edit" in the Course Batches list.
// Who can edit (the database enforces the same rule):
//   SuperAdmin / Team Lead → any batch, including its coordinator and team lead
//   Coordinator            → batches they created or in their assigned courses (not coordinator / team lead)
// The Batch ID (SM-[COURSE]-[STREAM]-[YYMM]-[SEQ]) is set when the batch is created and stays fixed (a Super Admin can regenerate it), so sessions, key dates and history stay attached.

const BATCH_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const BATCH_STATUSES = ['Upcoming', 'In-Progress', 'Completed', 'Dropped'];
const BATCH_STATUS_LABELS = { 'Upcoming': 'Upcoming', 'In-Progress': 'Running (In-Progress)', 'Completed': 'Completed', 'Dropped': 'Dropped' };
const beState = { id: null, orig: null, f: null, autoName: true, err: '', busy: false, cancelSessions: true };

// Whose batch it is (also decides who may add / change its sessions).
function canEditBatchSessions(b) {
  if (!currentUser || !b) return false;
  if (!can('sessions', 'edit')) return false;
  if (scopeAll()) return true;
  return b.coordinator_id === currentUser.user_id || (currentUser.assigned_courses || []).includes(b.course_name);
}
// Batch permissions come from Manage Users → Roles & Permissions (role defaults + individual grants / restrictions).
const userCanCreateBatch = () => can('batches', 'create');
const userCanEditBatches = () => can('batches', 'edit');
// Edit batch (details): needs the edit permission and the batch has to be in the user's scope.
function canEditBatch(b) {
  if (!userCanEditBatches() || !b) return false;
  return scopeAll() || b.coordinator_id === currentUser.user_id || (currentUser.assigned_courses || []).includes(b.course_name);
}

// Show or hide "Create New Batch" everywhere, then refresh the permissions from the server.
function applyBatchPermissions() {
  document.body.classList.toggle('no-create-batch', !userCanCreateBatch());
}
async function refreshMyPermissions() {
  if (!currentUser || !db) return;
  const changed = await loadMyAccess();
  applyBatchPermissions();
  if (changed) { applyAccessUI(); if (typeof renderBatchesTable === 'function') renderBatchesTable(); }
}
const canReassignBatchOwners = () => can('batches', 'edit') && scopeAll();

// Same format as Create New Batch: Course_Stream_Duration_[Tag_]MonthYear
function buildBatchName(f) {
  return [f.course, String(f.stream || '').replace(/\s+/g, '-'), f.duration, String(f.tag || '').trim().replace(/\s+/g, '-'), (f.month || '') + (f.year || '')]
    .filter(Boolean).join('_');
}
// Recover the sub-batch tag from a name built by the app; null if the name was typed by hand.
function parseBatchTag(b) {
  const f = { course: b.course_name, stream: b.stream_name, duration: b.duration, month: b.intake_month, year: b.intake_year };
  if (b.batch_name === buildBatchName({ ...f, tag: '' })) return '';
  const prefix = [f.course, String(f.stream || '').replace(/\s+/g, '-'), f.duration].filter(Boolean).join('_') + '_';
  const suffix = '_' + (f.month || '') + (f.year || '');
  const n = b.batch_name || '';
  if (n.startsWith(prefix) && n.endsWith(suffix) && n.length > prefix.length + suffix.length - 1) {
    return n.slice(prefix.length, n.length - suffix.length);
  }
  return null;
}

function openEditBatch(batchId) {
  const b = allBatchesCache.find(x => x.id === batchId) || (typeof activeBatch !== 'undefined' && activeBatch && activeBatch.id === batchId ? activeBatch : null);
  if (!b) return alert('Batch not found. Please reload the page.');
  if (!userCanEditBatches()) return alert('Your account does not have permission to edit batches. Ask a SuperAdmin.');
  if (!canEditBatch(b)) return alert('You can edit only your own batches or batches in your assigned courses.');
  const tag = parseBatchTag(b);
  beState.id = b.id;
  beState.orig = { ...b };
  beState.autoName = tag !== null;
  beState.err = '';
  beState.busy = false;
  beState.cancelSessions = true;
  beState.delOpen = false;
  beState.delText = '';
  beState.f = {
    course: b.course_name || '', stream: b.stream_name || '', duration: b.duration || '',
    month: b.intake_month || '', year: b.intake_year || '', tag: tag || '', name: b.batch_name || '',
    start: b.start_date || '', end: b.end_date || '', status: b.course_status || 'Upcoming',
    coordinator: b.coordinator_id || '', teamLead: b.team_lead_id || '',
    clubParent: b.club_parent_id || '', clubJoin: b.club_join_date || '', clubJoinSession: b.club_join_session_id || ''
  };
  beState.codeNext = null;
  beCheckCode(b);
  renderEditBatch();
  document.getElementById('modal-batch-edit').classList.remove('hidden');
}
function closeEditBatch() { document.getElementById('modal-batch-edit').classList.add('hidden'); }

// Option lists always include the batch's current value, even if it's no longer in the course list.
const withCurrent = (list, cur) => (cur && !list.includes(cur) ? [cur, ...list] : list);
function beOptions(list, cur, placeholder) {
  return (placeholder ? `<option value="">${esc(placeholder)}</option>` : '') +
    list.map(v => `<option value="${esc(v)}" ${v === cur ? 'selected' : ''}>${esc(v)}</option>`).join('');
}
function beYears(cur) {
  const y = new Date().getFullYear();
  const list = [];
  for (let i = y - 2; i <= y + 4; i++) list.push(String(i));
  return withCurrent(list, cur);
}

function beSet(field, value) {
  const f = beState.f;
  f[field] = value;
  beState.err = '';
  if (field === 'course') {
    const streams = COURSE_STREAMS_MAP[value] || [];
    if (!streams.includes(f.stream)) f.stream = streams.length === 1 ? streams[0] : '';
  }
  if (beState.autoName && field !== 'name') f.name = buildBatchName(f);
  if (field === 'name') beState.autoName = false;
  renderEditBatch();
}
function beToggleAuto(on) {
  beState.autoName = on;
  if (on) beState.f.name = buildBatchName(beState.f);
  renderEditBatch();
}

// "Clubbed with" part of the Edit batch window.
function beClubSection(f, o, sel, lbl) {
  const kids = allBatchesCache.filter(x => x.club_parent_id === o.id);
  if (kids.length) return `<div class="club-banner text-xs">🔗 <b>Main batch</b> for ${kids.map(k => esc(k.batch_code || k.batch_name)).join(', ')}.
    It can't be clubbed into another batch while those batches follow it.</div>`;
  const order = { Running: 0, Upcoming: 1, Completed: 2, Dropped: 3 };
  const mains = allBatchesCache.filter(x => x.id !== o.id && !x.club_parent_id)
    .sort((a, b) => (a.course_name === f.course ? 0 : 1) - (b.course_name === f.course ? 0 : 1) || order[batchStage(a)] - order[batchStage(b)] || String(a.batch_code).localeCompare(String(b.batch_code)));
  const join = f.clubJoin || f.start || '';
  // The main batch's shared sessions (not those reserved for another clubbed batch), in time order.
  const mainSes = f.clubParent ? allSessionsCache.filter(s => s.batch_id === f.clubParent && (!s.only_for_batch || s.only_for_batch === o.id))
    .sort((a, b) => sesStartMin(a) - sesStartMin(b)) : [];
  if (f.clubJoinSession && !mainSes.some(s => s.id === f.clubJoinSession)) f.clubJoinSession = '';
  const preview = f.clubParent ? effectiveBatchSessions({ ...o, club_parent_id: f.clubParent, club_join_session_id: f.clubJoinSession || null, club_join_date: f.clubJoinSession ? null : join, start_date: f.start }) : [];
  const sharedN = preview.filter(s => s._shared && !s._forUs).length, onlyN = preview.filter(s => s._forUs).length;
  const firstNo = (preview.find(s => s._shared && !s._forUs && s._no) || {})._no;
  const js = mainSes.find(s => s.id === f.clubJoinSession);
  return `<div class="bg-violet-50 border border-violet-200 rounded-lg p-3 space-y-2">
    <p class="text-xs font-bold text-violet-900">🔗 Clubbed batch (optional)</p>
    <p class="text-[11px] text-violet-900/80">Use this when this batch joins a longer batch part-way (e.g. the 6-week intake joins the Long Term batch). Choose the main batch's session where this batch joins: from that session on, the timetable is shared and this batch counts it as its Session 1. A session in the main timetable that only this batch attends (e.g. its intro) is marked "Only for" this batch in the main batch's session form.</p>
    <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
      <label class="${lbl}">Clubbed with (main batch)<select id="be-club" onchange="beSet('clubParent', this.value); beState.f.clubJoinSession = ''" class="${sel}">
        <option value="">— Not clubbed —</option>
        ${mains.map(m => `<option value="${esc(m.id)}" ${m.id === f.clubParent ? 'selected' : ''}>${esc(m.batch_code || '')} · ${esc(m.batch_name)}</option>`).join('')}</select></label>
      ${f.clubParent ? `<label class="${lbl}">Joins at session<select id="be-club-session" onchange="beSet('clubJoinSession', this.value)" class="${sel}">
          <option value="">— Use a join date instead —</option>
          ${mainSes.map(s => `<option value="${esc(s.id)}" ${s.id === f.clubJoinSession ? 'selected' : ''}>${esc(s.session_no || '')} · ${esc(fmtDMY(s.session_date))} · ${esc(String(s.session_name || '').slice(0, 40))}</option>`).join('')}</select></label>` : ''}
      ${f.clubParent && !f.clubJoinSession ? `<label class="${lbl}">Joins from (date)<input id="be-club-join" type="date" value="${esc(join)}" onchange="beSet('clubJoin', this.value)" class="${sel}"></label>` : ''}
    </div>
    ${f.clubParent ? `<p class="text-[11px] text-violet-900">This batch will follow <b>${sharedN}</b> shared session${sharedN === 1 ? '' : 's'} of the main batch from
      ${js ? `<b>${esc(js.session_no)}</b> (${esc(fmtDMY(js.session_date))})${firstNo ? `, which becomes its <b>${esc(firstNo)}</b>` : ''}. If that session is rescheduled, the join point moves with it` : esc(fmtDMY(join) || 'its start')}.
      ${onlyN ? ` Plus <b>${onlyN}</b> session${onlyN === 1 ? '' : 's'} marked only for this batch.` : ''}</p>` : ''}
  </div>`;
}

function renderEditBatch() {
  const box = document.getElementById('batch-edit-body');
  if (!box) return;
  const f = beState.f, o = beState.orig;
  const courses = withCurrent(Object.keys(COURSE_STREAMS_MAP), f.course);
  const streams = withCurrent(COURSE_STREAMS_MAP[f.course] || [], f.stream);
  const durations = withCurrent(DURATIONS, f.duration);
  const owners = canReassignBatchOwners();
  const active = (staffCache || []).filter(u => u.is_active !== false);
  const coordList = withCurrent(active.filter(u => u.role === 'Coordinator').map(u => u.user_id), f.coordinator);
  const tlList = withCurrent(active.filter(u => ['TeamLead', 'SuperAdmin'].includes(u.role)).map(u => u.user_id), f.teamLead);
  const staffLabel = id => { const u = (staffCache || []).find(x => x.user_id === id); return u ? `${u.full_name} (${id})` : id; };
  const sel = 'w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white';
  const lbl = 'block text-xs font-semibold text-slate-600 mb-1';
  const ses = allSessionsCache.filter(s => s.batch_id === o.id);
  const outside = ses.filter(s => !isOffSession(s) &&
    ((f.start && s.session_date < f.start) || (f.end && s.session_date > f.end)));
  const streamChanged = f.course !== o.course_name || f.stream !== o.stream_name;

  box.innerHTML = `
    <div class="flex items-start justify-between border-b pb-3 gap-3">
      <div>
        <h2 class="text-lg font-bold text-slate-900">Edit batch <span class="font-mono text-sm text-blue-900">${esc(o.batch_code || '')}</span></h2>
        <p class="text-xs text-slate-500">The Batch ID stays the same when you edit, so sessions, key dates and history stay with the batch.${o.legacy_code ? ` Old ID: <span class="font-mono">${esc(o.legacy_code)}</span>.` : ''}</p>
        ${beState.codeNext && typeof isSuperAdmin === 'function' && isSuperAdmin() ? `<div class="mt-2 text-[11px] bg-amber-50 border border-amber-200 text-amber-900 rounded-lg px-2.5 py-1.5">
          The saved course, stream or exam month no longer match this ID. For the saved details it would be <b class="font-mono">${esc(beState.codeNext)}</b>.
          <button type="button" onclick="beRegenerateCode()" class="ml-1 underline font-semibold">Change Batch ID</button></div>` : ''}
      </div>
      <button type="button" onclick="closeEditBatch()" class="text-slate-500 font-bold px-2">✕</button>
    </div>
    ${beState.err ? `<div class="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">${esc(beState.err)}</div>` : ''}

    <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
      <label class="${lbl}">Course *<select id="be-course" onchange="beSet('course', this.value)" class="${sel}">${beOptions(courses, f.course, 'Select course…')}</select></label>
      <label class="${lbl}">Stream *<select id="be-stream" onchange="beSet('stream', this.value)" class="${sel}">${beOptions(streams, f.stream, streams.length ? 'Select stream…' : 'No streams for this course')}</select></label>
      <label class="${lbl}">Duration<select id="be-duration" onchange="beSet('duration', this.value)" class="${sel}">${beOptions(durations, f.duration, '—')}</select></label>
      <label class="${lbl}">Sub-batch tag (optional)<input id="be-tag" value="${esc(f.tag)}" onchange="beSet('tag', this.value)" placeholder="e.g. Batch-A" class="${sel}"></label>
      <label class="${lbl}">Exam / intake month<select id="be-month" onchange="beSet('month', this.value)" class="${sel}">${beOptions(withCurrent(BATCH_MONTHS, f.month), f.month, '—')}</select></label>
      <label class="${lbl}">Year<select id="be-year" onchange="beSet('year', this.value)" class="${sel}">${beOptions(beYears(f.year), f.year, '—')}</select></label>
    </div>
    <p class="text-[11px] text-slate-500 -mt-1">Missing a course, stream or duration, or one is spelled wrong? <button type="button" onclick="openCatalogManager()" class="font-semibold text-blue-800 hover:underline">✎ Edit the lists</button></p>

    <div class="bg-slate-50 border border-slate-200 rounded-lg p-3 space-y-2">
      <label class="${lbl}">Batch name *<input id="be-name" value="${esc(f.name)}" onchange="beSet('name', this.value)" class="${sel} font-mono text-xs"></label>
      <label class="flex items-center gap-2 text-xs text-slate-700"><input type="checkbox" ${beState.autoName ? 'checked' : ''} onchange="beToggleAuto(this.checked)">
        Build the name from the details above (Course_Stream_Duration_Tag_MonthYear)</label>
      ${f.name !== o.batch_name ? `<p class="text-[11px] text-slate-500">Was: <span class="font-mono">${esc(o.batch_name)}</span></p>` : ''}
    </div>

    <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
      <label class="${lbl}">Course start date<input id="be-start" type="date" value="${esc(f.start)}" onchange="beSet('start', this.value)" class="${sel}"></label>
      <label class="${lbl}">Course end date<input id="be-end" type="date" value="${esc(f.end)}" onchange="beSet('end', this.value)" class="${sel}"></label>
      <label class="${lbl}">Batch status<select id="be-status" onchange="beSet('status', this.value)" class="${sel}">
        ${withCurrent(BATCH_STATUSES, f.status).map(v => `<option value="${esc(v)}" ${v === f.status ? 'selected' : ''}>${esc(BATCH_STATUS_LABELS[v] || v)}</option>`).join('')}</select></label>
    </div>
    <p class="text-[11px] text-slate-500 -mt-1">On the dashboard, Upcoming / Running / Completed follow the start and end dates automatically. Choose <b>Completed</b> to close a batch early, or <b>Dropped</b> if it was cancelled or discontinued.</p>
    ${f.status === 'Dropped' && o.course_status !== 'Dropped' ? (() => {
      const up = ses.filter(s => s.confirmation_status !== 'Cancelled' && s.session_date >= localDateStr());
      return `<div class="text-xs text-red-800 bg-red-50 border border-red-200 rounded-lg px-3 py-2 space-y-1">
        <p><b>Dropping this batch.</b> It will show as Dropped on the dashboard and stop appearing in notifications.</p>
        ${allBatchesCache.some(x => x.club_parent_id === o.id) ? `<p class="font-semibold">⚠ Other batches are clubbed with this one and use its sessions. Cancelling its sessions cancels them for those batches too.</p>` : ''}
        ${up.length ? `<label class="flex items-center gap-2"><input type="checkbox" ${beState.cancelSessions ? 'checked' : ''} onchange="beState.cancelSessions = this.checked">
          <span>Also mark its ${up.length} upcoming session${up.length > 1 ? 's' : ''} as <b>Cancelled</b> (frees the mentors' time)</span></label>` : '<p>It has no upcoming sessions.</p>'}
      </div>`; })() : ''}

    ${beClubSection(f, o, sel, lbl)}

    ${owners ? `
    <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 border-t pt-3">
      <label class="${lbl}">Coordinator<select id="be-coord" onchange="beSet('coordinator', this.value)" class="${sel}">
        <option value="">— none —</option>${coordList.map(id => `<option value="${esc(id)}" ${id === f.coordinator ? 'selected' : ''}>${esc(staffLabel(id))}</option>`).join('')}</select></label>
      <label class="${lbl}">Team lead<select id="be-tl" onchange="beSet('teamLead', this.value)" class="${sel}">
        <option value="">— none —</option>${tlList.map(id => `<option value="${esc(id)}" ${id === f.teamLead ? 'selected' : ''}>${esc(staffLabel(id))}</option>`).join('')}</select></label>
    </div>` : `<p class="text-[11px] text-slate-500 border-t pt-3">Coordinator: <b>${esc(staffLabel(f.coordinator) || '-')}</b> · Team lead: <b>${esc(staffLabel(f.teamLead) || '-')}</b>. Only SuperAdmins and Team Leads can change these.</p>`}

    ${streamChanged && ses.length ? `<div class="text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
      This batch already has ${ses.length} session${ses.length > 1 ? 's' : ''}. They stay in the batch with their current mentors. Mentors offered for new sessions will be those eligible for <b>${esc(f.course)} / ${esc(f.stream || '?')}</b>. Its key dates will move to the new course/stream too.</div>` : ''}
    ${outside.length ? `<div class="text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
      ${outside.length} session${outside.length > 1 ? 's fall' : ' falls'} outside the new start/end dates (e.g. ${esc(fmtSlot(outside[0].session_date, outside[0].start_time, outside[0].end_time, outside[0].timezone))}). You can still save; check those sessions afterwards.</div>` : ''}

    <div class="flex justify-end gap-2 pt-2 border-t">
      <button type="button" onclick="closeEditBatch()" class="px-4 py-2 rounded-lg border border-slate-300 text-sm font-semibold text-slate-700">Cancel</button>
      <button type="button" onclick="saveEditBatch()" ${beState.busy ? 'disabled' : ''} class="px-4 py-2 rounded-lg bg-blue-900 hover:bg-blue-800 text-white text-sm font-bold disabled:opacity-50">${beState.busy ? 'Saving…' : 'Save changes'}</button>
    </div>
    ${beDeleteSection(o)}`;
}

// ---- Delete batch (SuperAdmin only; the database refuses anyone else) ----
const canDeleteBatches = () => can('batches', 'delete');

function beDeleteSection(o) {
  if (!canDeleteBatches()) return '';
  const nSes = (allSessionsCache || []).filter(s => s.batch_id === o.id).length;
  const nKd = (typeof keyDatesCache !== 'undefined' ? keyDatesCache : []).filter(k => k.batch_id === o.id).length;
  const kids = allBatchesCache.filter(x => x.club_parent_id === o.id);
  const what = `its ${nSes} session${nSes === 1 ? '' : 's'}${nKd ? ` and ${nKd} key date${nKd === 1 ? '' : 's'}` : ''}`;
  if (!beState.delOpen) {
    return `<div class="mt-2 pt-3 border-t border-red-100 flex flex-wrap items-center justify-between gap-2">
      <p class="text-[11px] text-slate-500">Don't need this batch at all? You can delete it with ${esc(what)}.</p>
      <button type="button" onclick="beState.delOpen = true; beState.delText = ''; renderEditBatch(); setTimeout(() => { const i = document.getElementById('be-del-code'); if (i) i.focus(); }, 30)"
        class="px-3 py-1.5 rounded-lg border border-red-300 text-red-700 hover:bg-red-50 text-xs font-bold">🗑 Delete batch…</button>
    </div>`;
  }
  if (kids.length) {
    return `<div class="mt-2 text-xs text-red-900 bg-red-50 border border-red-200 rounded-lg px-3 py-2.5 space-y-2">
      <p class="font-bold">This batch can't be deleted yet.</p>
      <p>${kids.length === 1 ? 'Another batch is' : `${kids.length} other batches are`} clubbed with it and use its sessions:
        <b>${kids.map(k => esc(k.batch_code)).join(', ')}</b>. Deleting it would wipe those classes from them too.</p>
      <p>Open ${kids.length === 1 ? 'that batch' : 'each of those batches'} with <b>Edit</b> and remove the clubbing first, or set this batch to <b>Dropped</b> instead.</p>
      <div class="text-right"><button type="button" onclick="beState.delOpen = false; renderEditBatch()" class="px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-700 text-xs font-semibold">Close</button></div>
    </div>`;
  }
  const ok = String(beState.delText || '').trim().toUpperCase() === String(o.batch_code || '').toUpperCase();
  return `<div class="mt-2 text-xs text-red-900 bg-red-50 border border-red-200 rounded-lg px-3 py-3 space-y-2" role="alert">
    <p class="font-bold text-sm">Delete ${esc(o.batch_code)} permanently?</p>
    <p>This removes the batch <b>${esc(o.batch_name)}</b> and ${esc(what)} from the calendar, reports and mentor schedules. It can't be undone here
      (a copy of the batch details stays in the Activity log).</p>
    <p class="text-red-800">If the batch was only cancelled, setting its status to <b>Dropped</b> keeps its history instead.</p>
    ${o.club_parent_id ? `<p>It is clubbed with another batch; that batch and its sessions are not touched.</p>` : ''}
    <label class="block font-semibold">Type <span class="font-mono bg-white px-1 rounded border border-red-200">${esc(o.batch_code)}</span> to confirm
      <input id="be-del-code" autocomplete="off" value="${esc(beState.delText || '')}" oninput="beState.delText = this.value; document.getElementById('be-del-go').disabled = this.value.trim().toUpperCase() !== '${esc(String(o.batch_code || '').toUpperCase())}'"
        onkeydown="if (event.key === 'Enter' && !document.getElementById('be-del-go').disabled) deleteBatch()"
        class="mt-1 w-full px-3 py-2 border border-red-300 rounded-lg text-sm font-mono bg-white text-slate-900"></label>
    <div class="flex justify-end gap-2">
      <button type="button" onclick="beState.delOpen = false; renderEditBatch()" class="px-3 py-2 rounded-lg border border-slate-300 bg-white text-slate-700 text-xs font-semibold">Keep the batch</button>
      <button id="be-del-go" type="button" onclick="deleteBatch()" ${ok && !beState.busy ? '' : 'disabled'} class="px-3 py-2 rounded-lg bg-red-700 hover:bg-red-800 text-white text-xs font-bold disabled:opacity-40">${beState.busy ? 'Deleting…' : 'Delete batch and its sessions'}</button>
    </div>
  </div>`;
}

// Straight from a batch row: open Edit batch at the delete step.
function openDeleteBatch(batchId) {
  if (!canDeleteBatches()) return;
  openEditBatch(batchId);
  if (beState.id !== batchId) return;
  beState.delOpen = true; beState.delText = '';
  renderEditBatch();
  const i = document.getElementById('be-del-code');
  if (i) { i.scrollIntoView({ block: 'center' }); i.focus(); }
}

async function deleteBatch() {
  const o = beState.orig;
  if (!o || !canDeleteBatches()) return;
  if (String(beState.delText || '').trim().toUpperCase() !== String(o.batch_code || '').toUpperCase()) return;
  if (allBatchesCache.some(x => x.club_parent_id === o.id)) return renderEditBatch();
  beState.busy = true; beState.err = ''; renderEditBatch();
  const { data, error } = await db.from('batches').delete().eq('id', o.id).select('id');
  beState.busy = false;
  if (error || !data || !data.length) {
    beState.delOpen = false;
    beState.err = 'Could not delete the batch: ' + (error ? error.message : 'only a SuperAdmin can delete batches.');
    return renderEditBatch();
  }
  // Sessions and key dates go with the batch in the database; drop them from what's on screen too.
  allBatchesCache = allBatchesCache.filter(b => b.id !== o.id);
  allSessionsCache = (allSessionsCache || []).filter(s => s.batch_id !== o.id);
  if (typeof keyDatesCache !== 'undefined') keyDatesCache = keyDatesCache.filter(k => k.batch_id !== o.id);
  beState.delOpen = false;
  closeEditBatch();
  const ws = document.getElementById('view-batch-workspace');
  if (typeof loadExtraData === 'function') await loadExtraData();
  if (ws && !ws.classList.contains('hidden')) showView('view-home'); // showView reloads the dashboard
  else await loadHomeDashboard();
  showBatchSavedNote(`Batch ${o.batch_code} deleted.`);
}

async function saveEditBatch() {
  const f = beState.f, o = beState.orig;
  beState.err = '';
  const name = String(f.name || '').trim().replace(/\s+/g, ' ');
  if (!f.course || !f.stream) beState.err = 'Please choose a course and a stream.';
  else if (!name) beState.err = 'The batch name can\'t be empty.';
  else if (f.start && f.end && f.end < f.start) beState.err = 'The end date is before the start date.';
  if (beState.err) return renderEditBatch();

  const patch = {};
  const put = (col, val, old) => { if ((val || null) !== (old || null)) patch[col] = val || null; };
  put('course_name', f.course, o.course_name);
  put('stream_name', f.stream, o.stream_name);
  put('duration', f.duration, o.duration);
  put('intake_month', f.month, o.intake_month);
  put('intake_year', f.year, o.intake_year);
  put('batch_name', name, o.batch_name);
  put('start_date', f.start, o.start_date);
  put('end_date', f.end, o.end_date);
  put('course_status', f.status, o.course_status);
  put('club_parent_id', f.clubParent, o.club_parent_id);
  put('club_join_session_id', f.clubParent ? f.clubJoinSession : '', o.club_join_session_id);
  const jsDate = f.clubJoinSession ? (allSessionsCache.find(s => s.id === f.clubJoinSession) || {}).session_date : '';
  put('club_join_date', f.clubParent ? (jsDate || f.clubJoin || f.start) : '', o.club_join_date);
  if (canReassignBatchOwners()) {
    put('coordinator_id', f.coordinator, o.coordinator_id);
    put('team_lead_id', f.teamLead, o.team_lead_id);
  }
  if (!Object.keys(patch).length) { closeEditBatch(); return; }

  const clash = allBatchesCache.find(b => b.id !== o.id && String(b.batch_name).toLowerCase() === name.toLowerCase());
  if (patch.batch_name && clash && !confirm(`Another batch (${clash.batch_code}) already has the name "${name}". Save anyway?`)) return;
  if (!canReassignBatchOwners() && patch.course_name && !(currentUser.assigned_courses || []).includes(f.course) && o.coordinator_id !== currentUser.user_id) {
    beState.err = 'You can only move a batch into one of your assigned courses.';
    return renderEditBatch();
  }

  beState.busy = true; renderEditBatch();
  const { data, error } = await db.from('batches').update(patch).eq('id', o.id).select().single();
  beState.busy = false;
  if (error || !data) {
    beState.err = 'Could not save: ' + (error ? error.message : 'you may not have permission to edit this batch.');
    return renderEditBatch();
  }
  const i = allBatchesCache.findIndex(b => b.id === o.id);
  if (i >= 0) allBatchesCache[i] = data;
  let cancelled = 0;
  if (patch.course_status === 'Dropped' && beState.cancelSessions) {
    const { data: c, error: cErr } = await db.from('live_sessions').update({ confirmation_status: 'Cancelled' })
      .eq('batch_id', o.id).gte('session_date', localDateStr()).neq('confirmation_status', 'Cancelled').select('id');
    if (cErr) alert('The batch was marked Dropped, but its upcoming sessions could not be cancelled: ' + cErr.message);
    else cancelled = (c || []).length;
  }
  closeEditBatch();

  // Refresh everything that shows batches: key dates (course/stream follow the batch), batch page, dashboard tabs.
  if (typeof loadExtraData === 'function') await loadExtraData();
  const ws = document.getElementById('view-batch-workspace');
  if (ws && !ws.classList.contains('hidden')) await openBatchWorkspace(o.id);
  else await loadHomeDashboard();
  const n = Object.keys(patch).length;
  if (typeof showBatchSavedNote === 'function') showBatchSavedNote(`Batch ${data.batch_code} updated (${n} change${n > 1 ? 's' : ''})${cancelled ? `; ${cancelled} upcoming session${cancelled > 1 ? 's' : ''} cancelled` : ''}.`);
}

// A short "saved" note under the batch header (or an alert on the dashboard).
function showBatchSavedNote(text) {
  const ws = document.getElementById('view-batch-workspace');
  const note = document.getElementById('ws-batch-saved');
  if (ws && !ws.classList.contains('hidden') && note) {
    note.textContent = '✓ ' + text;
    note.classList.remove('hidden');
    clearTimeout(showBatchSavedNote.t);
    showBatchSavedNote.t = setTimeout(() => note.classList.add('hidden'), 6000);
  } else {
    let t = document.getElementById('sm-toast');
    if (!t) {
      t = document.createElement('div');
      t.id = 'sm-toast';
      t.setAttribute('role', 'status');
      t.className = 'fixed left-1/2 -translate-x-1/2 bottom-20 md:bottom-6 z-[60] bg-emerald-700 text-white text-sm font-semibold px-4 py-2.5 rounded-lg shadow-lg';
      document.body.appendChild(t);
    }
    t.textContent = '✓ ' + text;
    t.classList.remove('hidden');
    clearTimeout(showBatchSavedNote.t);
    showBatchSavedNote.t = setTimeout(() => t.classList.add('hidden'), 5000);
  }
}


// Super Admin only: does the saved batch's ID still match its course / stream / exam month? If not, offer a new one.
async function beCheckCode(b) {
  if (typeof isSuperAdmin !== 'function' || !isSuperAdmin() || !b) return;
  const { data } = await db.rpc('next_batch_code', { p_course: b.course_name, p_stream: b.stream_name, p_month: b.intake_month || null, p_year: b.intake_year || null, p_start: b.start_date || null, p_exclude: b.id });
  if (!data || beState.id !== b.id) return;
  const prefix = data.replace(/-\d+$/, '');
  if (String(b.batch_code || '').startsWith(prefix + '-')) return;
  beState.codeNext = data;
  renderEditBatch();
}

async function beRegenerateCode() {
  const o = beState.orig;
  if (!o || !confirm(`Change the Batch ID of ${o.batch_code} to ${beState.codeNext}?\n\nSessions, key dates and history stay with the batch. Calendars already sent out will show the old ID, and the old ID can still be searched.`)) return;
  const { data, error } = await db.rpc('admin_regenerate_batch_code', { p_batch: o.id });
  if (error) { beState.err = error.message; return renderEditBatch(); }
  const { data: fresh } = await db.from('batches').select('*').eq('id', o.id).single();
  if (fresh) {
    const i = allBatchesCache.findIndex(x => x.id === o.id); if (i >= 0) allBatchesCache[i] = fresh;
    if (typeof activeBatch !== 'undefined' && activeBatch && activeBatch.id === o.id) Object.assign(activeBatch, fresh);
  }
  closeEditBatch();
  if (typeof activeBatch !== 'undefined' && activeBatch && activeBatch.id === o.id && typeof openBatchWorkspace === 'function') await openBatchWorkspace(o.id);
  if (typeof showBatchSavedNote === 'function') showBatchSavedNote(`Batch ID changed to ${data}.`);
}
