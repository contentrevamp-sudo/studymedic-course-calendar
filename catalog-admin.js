// StudyMEDIC Course Calendar — manage the Course / Stream / Duration lists
// Opens from "✎ Edit list" next to Course Name, Stream / Part and Duration on Create New Batch.
//   Everyone signed in: see the lists and add entries (as before).
//   SuperAdmin / Team Lead: rename and delete. The database does the work (catalog_rename / catalog_delete):
//     a rename carries through to batches, batch names, stream owners, key dates and mentors with the same
//     spelling; a delete is refused while a batch still uses the entry.

const catState = { open: {}, edit: null, add: null, msg: '', err: '', busy: false, focus: null };
registerModule({ key: 'catalog', name: 'Course & Stream Lists', category: 'Reports & Key Details', description: 'Courses, streams and durations lists', actions: ['view', 'create', 'edit', 'delete'], sort: 110 });
const canManageCatalog = () => can('catalog', 'edit') || can('catalog', 'delete');

function openCatalogManager(focus) {
  Object.assign(catState, { edit: null, add: null, msg: '', err: '', busy: false, focus: focus || null });
  if (focus === 'stream') {
    const c = (document.getElementById('nb-course') || {}).value;
    if (c && COURSE_STREAMS_MAP[c]) catState.open[c] = true;
  }
  renderCatalogManager();
  document.getElementById('modal-catalog').classList.remove('hidden');
  if (focus === 'duration') setTimeout(() => document.getElementById('cat-durations')?.scrollIntoView({ block: 'start' }), 50);
}
function closeCatalogManager() { document.getElementById('modal-catalog').classList.add('hidden'); }

// ---- usage counts ----
const batchesUsing = (kind, course, value) => allBatchesCache.filter(b =>
  kind === 'course' ? b.course_name === value : kind === 'stream' ? (b.course_name === course && b.stream_name === value) : b.duration === value);
const mentorsUsing = (kind, course, value) => allMentorsCache.filter(m => m.status !== 'Not eligible' && (
  kind === 'course' ? m.courses?.[0] === value : m.courses?.[1] === `${course} :: ${value}`));
function mentorDoctors(rows) { return new Set(rows.map(m => m.mentor_code)).size; }

// Mentor stream names in this course that look like the given stream (for "Did you mean…").
function mentorStreamSuggestions(course, stream) {
  const counts = new Map();
  allMentorsCache.forEach(m => {
    if (m.courses?.[0] !== course || m.status === 'Not eligible') return;
    const s = String(m.courses[1] || '').split(' :: ')[1];
    if (s && s !== stream) counts.set(s, (counts.get(s) || 0) + 1);
  });
  const t = String(stream).toLowerCase().replace(/[^a-z0-9]/g, '');
  return [...counts.entries()]
    .filter(([s]) => { const k = s.toLowerCase().replace(/[^a-z0-9]/g, ''); return t && (k.includes(t) || t.includes(k)); })
    .sort((a, b) => b[1] - a[1]).slice(0, 3);
}

// Safe to place inside a double-quoted onclick="…" attribute, whatever the text contains.
const attrJson = v => JSON.stringify(v ?? null).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/'/g, '&#39;').replace(/</g, '&lt;');

const catBtn = 'px-2 py-1 text-[11px] font-semibold rounded-md border';
function catUsage(kind, course, value) {
  const b = batchesUsing(kind, course, value).length;
  const parts = [`${b} batch${b === 1 ? '' : 'es'}`];
  if (kind !== 'duration') {
    const m = mentorDoctors(mentorsUsing(kind, course, value));
    parts.push(`<span class="${m ? '' : 'text-amber-700 font-semibold'}">${m} mentor${m === 1 ? '' : 's'}</span>`);
  }
  return `<span class="text-[11px] text-slate-500 whitespace-nowrap">${parts.join(' · ')}</span>`;
}

function catActions(kind, course, value) {
  if (!canManageCatalog()) return '';
  const k = attrJson([kind, course, value]);
  return `<span class="flex gap-1 shrink-0">
    <button type="button" onclick="catStartRename(${k})" class="${catBtn} border-slate-300 text-slate-700 hover:bg-slate-50">✎ Rename</button>
    <button type="button" onclick="catDelete(${k})" class="${catBtn} border-red-200 text-red-700 hover:bg-red-50">Delete</button></span>`;
}

function catRenameForm(kind, course, value) {
  const e = catState.edit;
  if (!e || e.kind !== kind || e.course !== course || e.value !== value) return '';
  const b = batchesUsing(kind, course, value).length;
  return `<div class="mt-2 bg-blue-50 border border-blue-200 rounded-lg p-2 space-y-2">
    <div class="flex flex-wrap gap-2 items-center">
      <input id="cat-rename-input" value="${esc(e.text)}" oninput="catState.edit.text = this.value"
        onkeydown="if (event.key === 'Enter') catSaveRename(); if (event.key === 'Escape') catCancelRename();"
        class="flex-1 min-w-[12rem] border border-slate-300 rounded-lg px-2.5 py-1.5 text-sm bg-white">
      <button type="button" onclick="catSaveRename()" ${catState.busy ? 'disabled' : ''} class="px-3 py-1.5 bg-blue-900 hover:bg-blue-800 text-white text-xs font-semibold rounded-lg disabled:opacity-50">${catState.busy ? 'Saving…' : 'Save'}</button>
      <button type="button" onclick="catCancelRename()" class="px-3 py-1.5 border border-slate-300 bg-white text-xs font-semibold rounded-lg">Cancel</button>
    </div>
    ${b ? `<label class="flex items-center gap-2 text-[11px] text-slate-700"><input type="checkbox" ${e.names ? 'checked' : ''} onchange="catState.edit.names = this.checked">
      Also update the names of the ${b} batch${b === 1 ? '' : 'es'} using it (only names built automatically, e.g. Course_Stream_Duration_MonthYear)</label>` : ''}
    <p class="text-[11px] text-slate-600">Renaming updates ${b ? `the ${b} batch${b === 1 ? '' : 'es'}, ` : ''}stream owners, key dates${kind !== 'duration' ? ' and mentors spelled the same way' : ''}. If the new name already exists, the two are merged.</p>
  </div>`;
}

function renderCatalogManager() {
  const box = document.getElementById('catalog-body');
  if (!box) return;
  const manage = canManageCatalog();
  const courses = Object.keys(COURSE_STREAMS_MAP);
  const addForm = (kind, course) => {
    const a = catState.add;
    if (!a || a.kind !== kind || (a.course || null) !== (course || null)) return '';
    return `<div class="mt-2 flex flex-wrap gap-2 items-center bg-emerald-50 border border-emerald-200 rounded-lg p-2">
      <input id="cat-add-input" value="${esc(a.text)}" oninput="catState.add.text = this.value"
        onkeydown="if (event.key === 'Enter') catSaveAdd(); if (event.key === 'Escape') { catState.add = null; renderCatalogManager(); }"
        placeholder="${kind === 'course' ? 'New course, e.g. FRCOphth' : kind === 'stream' ? `New stream for ${esc(course)}, e.g. ${esc(course)} PART-1` : 'New duration, e.g. 6Months'}"
        class="flex-1 min-w-[12rem] border border-slate-300 rounded-lg px-2.5 py-1.5 text-sm bg-white">
      ${kind === 'course' ? `<input id="cat-add-stream" value="${esc(a.stream || '')}" oninput="catState.add.stream = this.value" placeholder="First stream (optional)" class="flex-1 min-w-[12rem] border border-slate-300 rounded-lg px-2.5 py-1.5 text-sm bg-white">` : ''}
      <button type="button" onclick="catSaveAdd()" ${catState.busy ? 'disabled' : ''} class="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold rounded-lg">Add</button>
      <button type="button" onclick="catState.add = null; renderCatalogManager()" class="px-3 py-1.5 border border-slate-300 bg-white text-xs font-semibold rounded-lg">Cancel</button>
    </div>`;
  };
  const startAdd = (kind, course) => `catStartAdd(${attrJson(kind)}, ${attrJson(course)})`;

  box.innerHTML = `
    <div class="flex items-start justify-between border-b pb-3 gap-3">
      <div>
        <h2 class="text-lg font-bold text-slate-900">Courses, streams &amp; durations</h2>
        <p class="text-xs text-slate-500">The lists used on Create New Batch and Edit batch. The short codes in grey build new Batch IDs: SM-<b>MRCOG</b>-<b>P3</b>-2611-01. ${manage ? 'Rename fixes a spelling everywhere it is used. Delete works only when no batch uses the entry.' : 'Only SuperAdmins and Team Leads can rename or delete entries.'}</p>
      </div>
      <button type="button" onclick="closeCatalogManager()" class="text-slate-500 font-bold px-2">✕</button>
    </div>
    ${catState.err ? `<div class="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">${esc(catState.err)}</div>` : ''}
    ${catState.msg ? `<div class="text-sm text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2">${esc(catState.msg)}</div>` : ''}

    <section class="space-y-2">
      <div class="flex items-center justify-between">
        <h3 class="text-sm font-bold text-slate-800">Courses and their streams</h3>
        <button type="button" onclick="${startAdd('course')}" class="text-xs font-semibold text-emerald-700 hover:underline">+ Add course</button>
      </div>
      ${addForm('course', null)}
      ${courses.length ? '' : '<p class="text-sm text-slate-500">No courses yet.</p>'}
      ${courses.map(c => {
        const streams = COURSE_STREAMS_MAP[c] || [];
        const open = catState.open[c] || (catState.edit && catState.edit.course === c) || (catState.add && catState.add.course === c);
        return `<div class="border border-slate-200 rounded-lg">
          <div class="flex flex-wrap items-center gap-2 px-3 py-2 bg-slate-50 rounded-t-lg">
            <button type="button" onclick="catToggle(${attrJson(c)}, ${open ? 'false' : 'true'})" class="text-slate-500 w-5">${open ? '▾' : '▸'}</button>
            <span class="font-bold text-blue-900 text-sm">${esc(c)}</span>
            ${catCodeChip(c, null)}
            <span class="text-[11px] text-slate-500">${streams.length} stream${streams.length === 1 ? '' : 's'}</span>
            ${catUsage('course', null, c)}
            <span class="flex-1"></span>
            ${catActions('course', null, c)}
          </div>
          ${catRenameForm('course', null, c) ? `<div class="px-3 pb-2">${catRenameForm('course', null, c)}</div>` : ''}
          ${catCodeForm(c, null) ? `<div class="px-3 pb-2">${catCodeForm(c, null)}</div>` : ''}
          ${open ? `<div class="divide-y divide-slate-100">
            ${streams.map(s => {
              const mentors = mentorDoctors(mentorsUsing('stream', c, s));
              const sugg = mentors ? [] : mentorStreamSuggestions(c, s);
              const sq = attrJson(['stream', c, s]);
              return `<div class="px-3 py-2 pl-10">
                <div class="flex flex-wrap items-center gap-2">
                  <span class="text-sm text-slate-800">${esc(s)}</span>
                  ${catCodeChip(c, s)}
                  ${catUsage('stream', c, s)}
                  <span class="flex-1"></span>
                  ${catActions('stream', c, s)}
                </div>
                ${!mentors ? `<p class="text-[11px] text-amber-800 mt-1">No mentor is listed under exactly “${esc(c)} / ${esc(s)}”, so batches in it won't find mentors.
                  ${sugg.length ? `Mentors use: ${sugg.map(([n, k]) => manage
                    ? `<button type="button" onclick="catUseSuggestion(${sq}, ${attrJson(n)})" class="underline font-semibold">${esc(n)}</button> (${k})`
                    : `<b>${esc(n)}</b> (${k})`).join(', ')}${manage ? ' — click to rename to that.' : ''}` : ''}</p>` : ''}
                ${catRenameForm('stream', c, s)}
                ${catCodeForm(c, s)}
              </div>`; }).join('')}
            <div class="px-3 py-2 pl-10">
              <button type="button" onclick="${startAdd('stream', c)}" class="text-xs font-semibold text-emerald-700 hover:underline">+ Add stream to ${esc(c)}</button>
              ${addForm('stream', c)}
            </div>
          </div>` : ''}
        </div>`; }).join('')}
    </section>

    <section id="cat-durations" class="space-y-2 border-t pt-3">
      <div class="flex items-center justify-between">
        <h3 class="text-sm font-bold text-slate-800">Durations</h3>
        <button type="button" onclick="${startAdd('duration')}" class="text-xs font-semibold text-emerald-700 hover:underline">+ Add duration</button>
      </div>
      ${addForm('duration', null)}
      ${DURATIONS.length ? '' : '<p class="text-sm text-slate-500">No durations yet.</p>'}
      <div class="border border-slate-200 rounded-lg divide-y divide-slate-100">
        ${DURATIONS.map(d => `<div class="px-3 py-2">
          <div class="flex flex-wrap items-center gap-2">
            <span class="text-sm text-slate-800">${esc(d)}</span>
            ${catUsage('duration', null, d)}
            <span class="flex-1"></span>
            ${catActions('duration', null, d)}
          </div>
          ${catRenameForm('duration', null, d)}
        </div>`).join('')}
      </div>
    </section>
    <div class="flex justify-end pt-2 border-t">
      <button type="button" onclick="closeCatalogManager()" class="px-4 py-2 rounded-lg border border-slate-300 text-sm font-semibold text-slate-700">Done</button>
    </div>`;
  if (catState.edit) setTimeout(() => { const i = document.getElementById('cat-rename-input'); if (i && document.activeElement !== i) { i.focus(); i.select(); } }, 0);
}

function catStartRename([kind, course, value]) {
  catState.edit = { kind, course, value, text: value, names: true };
  catState.add = null; catState.err = ''; catState.msg = '';
  if (course) catState.open[course] = true;
  renderCatalogManager();
}
function catStartAdd(kind, course) {
  catState.add = { kind, course: course || null, text: '' };
  catState.edit = null; catState.err = ''; catState.msg = '';
  if (course) catState.open[course] = true;
  renderCatalogManager();
  setTimeout(() => document.getElementById('cat-add-input')?.focus(), 0);
}
function catToggle(course, open) { catState.open[course] = open; renderCatalogManager(); }
function catCancelRename() { catState.edit = null; renderCatalogManager(); }
function catUseSuggestion(key, name) { catStartRename(key); catState.edit.text = name; renderCatalogManager(); }

// After a change: reload the lists, mentors and batches, and redraw whatever is open.
async function catAfterChange(keep) {
  await loadCatalog();
  populateCourseDropdowns(keep || {});
  if (typeof reloadMentors === 'function') await reloadMentors();
  if (typeof loadExtraData === 'function') await loadExtraData();
  const ws = document.getElementById('view-batch-workspace');
  if (ws && !ws.classList.contains('hidden') && typeof activeBatch !== 'undefined' && activeBatch) await openBatchWorkspace(activeBatch.id);
  else { const { data } = await db.from('batches').select('*').order('created_at', { ascending: false }); if (data) allBatchesCache = data;
         const home = document.getElementById('view-home'); if (home && !home.classList.contains('hidden')) await loadHomeDashboard(); }
  const be = document.getElementById('modal-batch-edit');
  if (be && !be.classList.contains('hidden') && typeof beState !== 'undefined' && beState.id) {
    const b = allBatchesCache.find(x => x.id === beState.id);
    if (b) openEditBatch(b.id);
  }
}

async function catSaveRename() {
  const e = catState.edit;
  if (!e) return;
  const text = e.text.trim().replace(/\s+/g, ' ');
  if (!text) { catState.err = 'Please type the new name.'; return renderCatalogManager(); }
  if (text === e.value) { catState.edit = null; return renderCatalogManager(); }
  const exists = e.kind === 'course' ? Object.keys(COURSE_STREAMS_MAP).includes(text)
    : e.kind === 'stream' ? (COURSE_STREAMS_MAP[e.course] || []).includes(text) : DURATIONS.includes(text.replace(/\s+/g, ''));
  const b = batchesUsing(e.kind, e.course, e.value).length;
  const m = e.kind === 'duration' ? 0 : mentorsUsing(e.kind, e.course, e.value).length;
  const what = e.kind === 'stream' ? `stream "${e.value}" in ${e.course}` : `${e.kind} "${e.value}"`;
  const lines = [`Rename ${what} to "${text}"?`, ''];
  if (exists) lines.push(`"${text}" already exists — the two will be merged into one.`);
  lines.push(`This updates ${b} batch${b === 1 ? '' : 'es'}${m ? ` and ${m} mentor stream entr${m === 1 ? 'y' : 'ies'}` : ''}.`);
  if (!confirm(lines.join('\n'))) return;

  catState.busy = true; catState.err = ''; renderCatalogManager();
  const { data, error } = await db.rpc('catalog_rename', { p_kind: e.kind, p_course: e.course, p_old: e.value, p_new: text, p_rename_batch_names: !!e.names });
  catState.busy = false;
  if (error) { catState.err = error.message; return renderCatalogManager(); }
  const r = data || {};
  const nb = document.getElementById('nb-course');
  const keep = {};
  if (e.kind === 'course' && nb && nb.value === e.value) keep.course = r.new;
  if (e.kind === 'stream' && nb && nb.value === e.course && document.getElementById('nb-stream').value === e.value) { keep.course = e.course; keep.stream = r.new; }
  if (e.kind === 'duration' && document.getElementById('nb-duration').value === e.value) keep.duration = r.new;
  catState.edit = null;
  if (e.kind === 'course') { delete catState.open[e.value]; catState.open[r.new] = true; }
  catState.msg = `Renamed to "${r.new}"${r.merged ? ' (merged with the existing entry)' : ''}: ${r.batches} batch${r.batches === 1 ? '' : 'es'}`
    + `${r.batch_names ? `, ${r.batch_names} batch name${r.batch_names === 1 ? '' : 's'}` : ''}`
    + `${r.mentors ? `, ${r.mentors} mentor stream entr${r.mentors === 1 ? 'y' : 'ies'}` : ''} updated.`
    + `${r.mentors_skipped ? ` ${r.mentors_skipped} mentor entr${r.mentors_skipped === 1 ? 'y was' : 'ies were'} left as they were because the mentor already had the new name.` : ''}`;
  await catAfterChange(keep);
  renderCatalogManager();
}

async function catDelete([kind, course, value]) {
  catState.err = ''; catState.msg = ''; catState.edit = null;
  const b = batchesUsing(kind, course, value);
  const what = kind === 'stream' ? `stream "${value}" from ${course}` : `${kind} "${value}"`;
  if (b.length) {
    catState.err = `Can't delete ${what}: ${b.length} batch${b.length === 1 ? '' : 'es'} still use it (${b.slice(0, 3).map(x => x.batch_code).join(', ')}${b.length > 3 ? '…' : ''}). Rename it instead, or change those batches first.`;
    return renderCatalogManager();
  }
  const m = kind === 'duration' ? 0 : mentorDoctors(mentorsUsing(kind, course, value));
  const extra = kind === 'course' ? `\n\nAll ${(COURSE_STREAMS_MAP[value] || []).length} of its streams are removed from the list too.` : '';
  const mentorNote = m ? `\n\n${m} mentor${m === 1 ? ' is' : 's are'} listed under it in the mentor database; they are not changed.` : '';
  if (!confirm(`Delete ${what} from the list?${extra}${mentorNote}`)) return;
  const { error } = await db.rpc('catalog_delete', { p_kind: kind, p_course: course, p_value: value });
  if (error) { catState.err = error.message; return renderCatalogManager(); }
  catState.msg = `Deleted ${what}.`;
  await catAfterChange();
  renderCatalogManager();
}

async function catSaveAdd() {
  const a = catState.add;
  if (!a) return;
  catState.err = ''; catState.msg = '';
  const text = String(a.text || '').trim().replace(/\s+/g, ' ');
  if (!text) { catState.err = 'Please type a name first.'; return renderCatalogManager(); }
  let res, label = text;
  if (a.kind === 'course') {
    if (Object.keys(COURSE_STREAMS_MAP).some(c => c.toLowerCase() === text.toLowerCase())) { catState.err = `"${text}" is already in the list.`; return renderCatalogManager(); }
    const stream = String(a.stream || '').trim().replace(/\s+/g, ' ') || text;
    res = await db.from('course_streams').insert([{ course: text, stream }]);
    catState.open[text] = true;
  } else if (a.kind === 'stream') {
    if ((COURSE_STREAMS_MAP[a.course] || []).some(s => s.toLowerCase() === text.toLowerCase())) { catState.err = `"${text}" is already a stream of ${a.course}.`; return renderCatalogManager(); }
    res = await db.from('course_streams').insert([{ course: a.course, stream: text }]);
  } else {
    label = text.replace(/\s+/g, '');
    if (DURATIONS.some(d => d.toLowerCase() === label.toLowerCase())) { catState.err = `"${label}" is already in the list.`; return renderCatalogManager(); }
    res = await db.from('batch_durations').insert([{ label }]);
  }
  if (res.error) { catState.err = res.error.code === '23505' ? 'That entry already exists.' : `Could not save: ${res.error.message}`; return renderCatalogManager(); }
  catState.add = null;
  catState.msg = `Added "${label}".`;
  await loadCatalog();
  populateCourseDropdowns({});
  renderCatalogManager();
}


// ---------- Batch ID short codes (SM-[COURSE]-[STREAM]-…) ----------
function catCodeOf(course, stream) {
  const c = (typeof CATALOG_CODES !== 'undefined' && CATALOG_CODES[course]) || { code: '', streams: {} };
  return stream == null ? c.code : (c.streams[stream] || '');
}
function catCodeChip(course, stream) {
  const code = catCodeOf(course, stream);
  const tip = stream == null ? `Course code in Batch IDs (SM-${code || '…'}-…)` : `Stream code in Batch IDs (SM-${catCodeOf(course, null) || '…'}-${code || '…'}-YYMM-01)`;
  const chip = `<span class="font-mono text-[10px] font-bold px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200 text-slate-600">${esc(code || '—')}</span>`;
  return canManageCatalog()
    ? `<button type="button" title="${esc(tip)} — click to change" onclick="catStartCode(${attrJson(course)}, ${attrJson(stream)})" class="hover:opacity-75">${chip}</button>`
    : `<span title="${esc(tip)}">${chip}</span>`;
}
function catStartCode(course, stream) {
  catState.code = { course, stream, cc: catCodeOf(course, null), sc: stream == null ? '' : catCodeOf(course, stream) };
  catState.err = ''; catState.msg = '';
  renderCatalogManager();
}
function catCodeForm(course, stream) {
  const e = catState.code;
  if (!e || e.course !== course || e.stream !== stream) return '';
  const inp = 'border border-slate-300 rounded-lg px-2.5 py-1.5 text-sm bg-white font-mono uppercase';
  const yymm = (() => { const d = new Date(); return String(d.getFullYear() % 100).padStart(2, '0') + String(d.getMonth() + 1).padStart(2, '0'); })();
  return `<div class="mt-2 bg-slate-50 border border-slate-200 rounded-lg p-2 space-y-2">
    <div class="flex flex-wrap gap-2 items-center text-xs">
      <label class="font-semibold text-slate-700">Course code <input id="cat-cc" value="${esc(e.cc)}" maxlength="10" oninput="catState.code.cc = this.value.toUpperCase().replace(/[^A-Z0-9]/g, ''); this.value = catState.code.cc; catCodeHint()" class="${inp} w-28"></label>
      ${stream != null ? `<label class="font-semibold text-slate-700">Stream code <input id="cat-sc" value="${esc(e.sc)}" maxlength="8" oninput="catState.code.sc = this.value.toUpperCase().replace(/[^A-Z0-9]/g, ''); this.value = catState.code.sc; catCodeHint()" class="${inp} w-24"></label>` : ''}
      <button type="button" onclick="catSaveCode()" ${catState.busy ? 'disabled' : ''} class="px-3 py-1.5 bg-blue-900 hover:bg-blue-800 text-white text-xs font-semibold rounded-lg disabled:opacity-50">${catState.busy ? 'Saving…' : 'Save'}</button>
      <button type="button" onclick="catState.code = null; renderCatalogManager()" class="px-3 py-1.5 border border-slate-300 bg-white text-xs font-semibold rounded-lg">Cancel</button>
    </div>
    <p class="text-[11px] text-slate-600">New batches will get IDs like <b id="cat-code-hint" class="font-mono">SM-${esc(e.cc || '…')}-${esc(stream != null ? (e.sc || '…') : 'P1')}-${yymm}-01</b>. ${stream == null ? 'The course code applies to all its streams. ' : ''}Existing Batch IDs don't change.</p>
  </div>`;
}
function catCodeHint() {
  const e = catState.code, h = document.getElementById('cat-code-hint');
  if (e && h) h.textContent = h.textContent.replace(/^SM-[^-]*-[^-]*-/, `SM-${e.cc || '…'}-${e.stream != null ? (e.sc || '…') : 'P1'}-`);
}
async function catSaveCode() {
  const e = catState.code;
  if (!e) return;
  catState.busy = true; renderCatalogManager();
  const { error } = await db.rpc('catalog_set_codes', { p_course: e.course, p_stream: e.stream, p_course_code: e.cc, p_stream_code: e.stream == null ? null : e.sc });
  catState.busy = false;
  if (error) { catState.err = error.message; return renderCatalogManager(); }
  catState.code = null;
  catState.msg = `Batch ID codes saved for ${e.course}${e.stream != null ? ' / ' + e.stream : ''}.`;
  await loadCatalog();
  renderCatalogManager();
}
