// ==================== TASKS (Team Management) ====================
// Tasks assigned by one team member to another (table `tasks`, migration 018).
//  * Everyone sees the tasks assigned to them (Dashboard "My tasks", the bell, this page) and can change their status.
//  * Task Assignments – View: see every task. Create: assign tasks (also from the Team Directory).
//    Edit / Delete: any task. The person who assigned a task can always edit or delete it.
// The database enforces the same rules and writes every change to the Activity Log.

registerModule({ key: 'tasks', name: 'Task Assignments', category: 'Team Management', description: 'View = all tasks; Create = assign tasks; Edit / Delete = any task. Everyone sees and updates the tasks assigned to them.',
  actions: ['view', 'create', 'edit', 'delete'], sort: 160, tabs: ['tasks'] });

const TASK_PRIORITIES = ['Low', 'Medium', 'High', 'Urgent'];
const TASK_STATUSES = ['Open', 'In progress', 'Done', 'Cancelled'];
const TASK_PRI_CLS = { Low: 'bg-slate-100 text-slate-600', Medium: 'bg-blue-50 text-blue-800', High: 'bg-amber-100 text-amber-800', Urgent: 'bg-red-100 text-red-800' };
const TASK_ST_CLS = { Open: 'bg-slate-100 text-slate-700', 'In progress': 'bg-blue-50 text-blue-800', Done: 'bg-emerald-50 text-emerald-700', Cancelled: 'bg-slate-100 text-slate-400 line-through' };
let tasksCache = null, tasksLoadedAt = 0;
const tkState = { scope: 'mine', status: 'active', priority: '', who: '', q: '' };

const tkName = id => ((typeof staffCache !== 'undefined' ? staffCache : []).find(u => u.user_id === id) || {}).full_name || id || '';
const tkOpen = t => t.status === 'Open' || t.status === 'In progress';
const tkOverdue = t => tkOpen(t) && t.due_date && t.due_date < localDateStr();
const tkCanEdit = t => !!currentUser && (can('tasks', 'edit') || t.assigned_by === currentUser.user_id);
const tkCanDelete = t => !!currentUser && (can('tasks', 'delete') || t.assigned_by === currentUser.user_id);
const tkCanStatus = t => !!currentUser && (tkCanEdit(t) || t.assigned_to === currentUser.user_id);
function tkDue(t) {
  if (!t.due_date) return '<span class="text-slate-400">No due date</span>';
  const d = Math.round((new Date(t.due_date + 'T00:00:00') - new Date(localDateStr() + 'T00:00:00')) / 864e5);
  const cls = !tkOpen(t) ? 'text-slate-500' : d < 0 ? 'text-red-700 font-semibold' : d <= 1 ? 'text-amber-700 font-semibold' : 'text-slate-700';
  const rel = !tkOpen(t) ? '' : d < 0 ? ` · ${-d} day${d === -1 ? '' : 's'} overdue` : d === 0 ? ' · today' : d === 1 ? ' · tomorrow' : ` · in ${d} days`;
  return `<span class="${cls}">${esc(fmtDMY(t.due_date))}${rel}</span>`;
}
const tkPill = (txt, cls) => `<span class="inline-block px-2 py-0.5 rounded-full text-[11px] font-semibold whitespace-nowrap ${cls}">${esc(txt)}</span>`;

async function loadTasks() {
  const { data, error } = await db.from('tasks').select('*').order('due_date', { ascending: true, nullsFirst: false }).order('created_at', { ascending: false });
  if (error) { tasksCache = []; return false; }
  tasksCache = data || [];
  tasksLoadedAt = Date.now();
  return true;
}
async function tkRefreshViews() {
  await loadTasks();
  if (activeHomeTab === 'tasks') renderTasksPage();
  if (activeHomeTab === 'teamdir' && typeof renderTeamDirectory === 'function') renderTeamDirectory();
  if (activeHomeTab === 'my') renderMyTasksPanel();
  if (typeof refreshNotifications === 'function') refreshNotifications();
}

// ---------- assign / edit dialog ----------
async function openTaskDialog(opts = {}) {
  const t = opts.task || null;
  if (!t && !can('tasks', 'create')) return accToast('You do not have permission to assign tasks.', 'err');
  if (t && !tkCanEdit(t)) return;
  const staff = (typeof staffCache !== 'undefined' ? staffCache : []).filter(u => u.is_active !== false || (t && u.user_id === t.assigned_to))
    .sort((a, b) => a.full_name.localeCompare(b.full_name));
  const to = t ? t.assigned_to : opts.to || '';
  const batches = [...allBatchesCache].sort((a, b) => String(a.batch_code).localeCompare(String(b.batch_code)));
  const v = await accDialog({
    title: t ? 'Edit task' : `Assign a task${to ? ' to ' + tkName(to) : ''}`, ok: t ? 'Save task' : 'Assign task',
    body: `
      <label class="acc-lbl">Task<input name="title" required maxlength="200" class="acc-in" value="${esc(t ? t.title : '')}" placeholder="e.g. Upload the MRCPCH June course calendar to the LMS"></label>
      <label class="acc-lbl">Details <span class="font-normal text-slate-400">(optional)</span><textarea name="details" rows="3" class="acc-in" placeholder="What needs to be done, links, notes">${esc(t ? t.details || '' : '')}</textarea></label>
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <label class="acc-lbl">Assign to<select name="to" required class="acc-in bg-white"><option value="">Choose a person…</option>
          ${staff.map(u => `<option value="${esc(u.user_id)}" ${u.user_id === to ? 'selected' : ''}>${esc(u.full_name)} (${esc(roleLabel(u.role))})</option>`).join('')}</select></label>
        <label class="acc-lbl">Due date <span class="font-normal text-slate-400">(optional)</span><input name="due" type="date" class="acc-in" value="${esc(t ? t.due_date || '' : '')}"></label>
        <label class="acc-lbl">Priority<select name="priority" class="acc-in bg-white">${TASK_PRIORITIES.map(p => `<option ${(t ? t.priority : 'Medium') === p ? 'selected' : ''}>${p}</option>`).join('')}</select></label>
        ${t ? `<label class="acc-lbl">Status<select name="status" class="acc-in bg-white">${TASK_STATUSES.map(p => `<option ${t.status === p ? 'selected' : ''}>${p}</option>`).join('')}</select></label>` : '<span></span>'}
        <label class="acc-lbl sm:col-span-2">Related batch <span class="font-normal text-slate-400">(optional)</span><select name="batch" class="acc-in bg-white"><option value="">None</option>
          ${batches.map(b => `<option value="${esc(b.id)}" ${(t ? t.batch_id : opts.batch) === b.id ? 'selected' : ''}>${esc(b.batch_code)} · ${esc(b.batch_name)}</option>`).join('')}</select></label>
      </div>
      <p class="text-xs text-slate-500">The person sees it on their Dashboard and in the 🔔 bell, and can update the status.</p>`,
    form: f => (!(f.title || '').trim() ? 'Please describe the task.' : !f.to ? 'Choose who the task is for.' : '')
  });
  if (!v) return;
  const row = { title: v.title.trim(), details: (v.details || '').trim() || null, assigned_to: v.to, due_date: v.due || null, priority: v.priority, batch_id: v.batch || null };
  let res;
  if (t) res = await db.from('tasks').update({ ...row, status: v.status }).eq('id', t.id).select('id');
  else res = await db.from('tasks').insert([{ ...row, status: 'Open', assigned_by: currentUser.user_id }]).select('id');
  if (res.error) return accToast(res.error.message, 'err');
  if (t && (!res.data || !res.data.length)) return accToast('The task could not be changed (no permission).', 'err');
  accToast(t ? 'Task saved.' : `Task assigned to ${tkName(v.to)}.`);
  await tkRefreshViews();
}

async function setTaskStatus(id, status) {
  const t = (tasksCache || []).find(x => x.id === id);
  if (!t || !tkCanStatus(t)) return;
  let note = t.status_note;
  if (status === 'Cancelled' || (status === 'Done' && t.assigned_to === currentUser.user_id)) {
    const v = await accDialog({ title: `Mark "${t.title}" as ${status.toLowerCase()}?`, ok: `Mark ${status.toLowerCase()}`,
      body: `<label class="acc-lbl">Note <span class="font-normal text-slate-400">(optional)</span><input name="note" class="acc-in" value="${esc(note || '')}" placeholder="${status === 'Done' ? 'e.g. Uploaded, link in the LMS' : 'Why it was cancelled'}"></label>`, form: () => '' });
    if (!v) { await tkRefreshViews(); return; }
    note = v.note;
  }
  const { data, error } = await db.from('tasks').update({ status, status_note: note || null }).eq('id', id).select('id');
  if (error || !data || !data.length) return accToast(error ? error.message : 'The status could not be changed.', 'err');
  accToast(`Task marked ${status.toLowerCase()}.`);
  await tkRefreshViews();
}

async function deleteTask(id) {
  const t = (tasksCache || []).find(x => x.id === id);
  if (!t || !tkCanDelete(t)) return;
  const ok = await accDialog({ title: 'Delete this task?', ok: 'Delete task', danger: true,
    body: `<p class="text-sm text-slate-700"><b>${esc(t.title)}</b> (assigned to ${esc(tkName(t.assigned_to))}) will be removed. The Activity Log keeps a copy.</p>` });
  if (!ok) return;
  const { data, error } = await db.from('tasks').delete().eq('id', id).select('id');
  if (error || !data || !data.length) return accToast(error ? error.message : 'The task could not be deleted.', 'err');
  accToast('Task deleted.');
  await tkRefreshViews();
}

// A status picker (or a plain badge when the user can't change it).
function tkStatusCell(t) {
  if (!tkCanStatus(t)) return tkPill(t.status, TASK_ST_CLS[t.status]);
  return `<select aria-label="Status of ${esc(t.title)}" onchange="setTaskStatus('${t.id}', this.value)" class="tk-status ${TASK_ST_CLS[t.status]}">
    ${TASK_STATUSES.map(s => `<option ${t.status === s ? 'selected' : ''}>${s}</option>`).join('')}</select>`;
}
function tkRowHtml(t, opts = {}) {
  const b = t.batch_id ? allBatchesCache.find(x => x.id === t.batch_id) : null;
  return `<tr class="${tkOverdue(t) ? 'bg-red-50/40' : ''}">
    <td class="py-2.5 px-3"><div class="font-semibold text-slate-900 ${t.status === 'Cancelled' ? 'line-through text-slate-400' : ''}">${esc(t.title)}</div>
      ${t.details ? `<div class="text-xs text-slate-600 mt-0.5 whitespace-pre-line">${esc(t.details)}</div>` : ''}
      ${t.status_note ? `<div class="text-xs text-emerald-800 mt-0.5">📝 ${esc(t.status_note)}</div>` : ''}
      ${b ? `<button type="button" onclick="openBatchWorkspace('${esc(b.id)}')" class="text-[11px] font-mono text-blue-800 hover:underline">${esc(b.batch_code)}</button>` : ''}</td>
    ${opts.hideTo ? '' : `<td class="py-2.5 px-3 text-sm whitespace-nowrap">${esc(tkName(t.assigned_to))}</td>`}
    ${opts.hideBy ? '' : `<td class="py-2.5 px-3 text-xs text-slate-600 whitespace-nowrap">${esc(tkName(t.assigned_by))}${t.created_at ? `<div class="text-slate-400">${esc(fmtDMY(String(t.created_at).slice(0, 10)))}</div>` : ''}</td>`}
    <td class="py-2.5 px-3 text-xs whitespace-nowrap">${tkDue(t)}</td>
    <td class="py-2.5 px-3">${tkPill(t.priority, TASK_PRI_CLS[t.priority])}</td>
    <td class="py-2.5 px-3">${tkStatusCell(t)}${t.completed_at ? `<div class="text-[10px] text-slate-500 mt-0.5">${esc(fmtDMY(String(t.completed_at).slice(0, 10)))}</div>` : ''}</td>
    <td class="py-2.5 px-3 text-right whitespace-nowrap">
      ${tkCanEdit(t) ? `<button type="button" title="Edit task" aria-label="Edit task" onclick="openTaskDialog({task: (tasksCache || []).find(x => x.id === '${t.id}')})" class="tk-btn">✎</button>` : ''}
      ${tkCanDelete(t) ? `<button type="button" title="Delete task" aria-label="Delete task" onclick="deleteTask('${t.id}')" class="tk-btn is-danger">🗑</button>` : ''}</td></tr>`;
}
function tkTable(list, opts = {}) {
  if (!list.length) return `<p class="p-6 text-center text-sm text-slate-500">${opts.empty || 'No tasks.'}</p>`;
  return `<div class="overflow-x-auto"><table class="w-full text-sm">
    <thead class="bg-slate-50 text-[11px] uppercase text-slate-500"><tr><th class="text-left px-3 py-2">Task</th>${opts.hideTo ? '' : '<th class="text-left px-3 py-2">Assigned to</th>'}
      ${opts.hideBy ? '' : '<th class="text-left px-3 py-2">Assigned by</th>'}<th class="text-left px-3 py-2">Due</th><th class="text-left px-3 py-2">Priority</th><th class="text-left px-3 py-2">Status</th><th></th></tr></thead>
    <tbody class="divide-y divide-slate-100">${list.map(t => tkRowHtml(t, opts)).join('')}</tbody></table></div>`;
}
const tkSort = list => [...list].sort((a, b) => Number(tkOpen(b)) - Number(tkOpen(a)) || (a.due_date || '9999').localeCompare(b.due_date || '9999') ||
  TASK_PRIORITIES.indexOf(b.priority) - TASK_PRIORITIES.indexOf(a.priority));

// ---------- Task Assignments page ----------
async function renderTasksPage() {
  const box = document.getElementById('home-tab-tasks');
  if (!box) return;
  if (!tasksCache) { box.innerHTML = '<div class="bg-white rounded-xl border border-slate-200 p-8 text-sm text-slate-500">Loading tasks…</div>'; await loadTasks(); }
  const me = currentUser.user_id, all = tasksCache || [];
  if (tkState.scope === 'all' && !can('tasks', 'view')) tkState.scope = 'mine';
  const scoped = tkState.scope === 'mine' ? all.filter(t => t.assigned_to === me) : tkState.scope === 'byme' ? all.filter(t => t.assigned_by === me) : all;
  const q = tkState.q.trim().toLowerCase();
  const list = tkSort(scoped.filter(t => (tkState.status === 'active' ? tkOpen(t) : tkState.status === 'overdue' ? tkOverdue(t) : !tkState.status || t.status === tkState.status)
    && (!tkState.priority || t.priority === tkState.priority) && (!tkState.who || t.assigned_to === tkState.who)
    && (!q || [t.title, t.details, t.status_note, tkName(t.assigned_to), tkName(t.assigned_by)].join(' ').toLowerCase().includes(q))));
  const d30 = addDays(localDateStr(), -30);
  const stat = (label, n, cls, st) => `<button type="button" onclick="tkState.status='${st}'; renderTasksPage()" class="tk-kpi ${tkState.status === st ? 'is-on' : ''}">
    <span class="md-k">${label}</span><span class="block text-3xl font-bold mt-1 ${cls}">${n}</span></button>`;
  const people = [...new Set(scoped.map(t => t.assigned_to))].sort((a, b) => tkName(a).localeCompare(tkName(b)));
  const sel = 'rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white';
  box.innerHTML = `<div class="space-y-4">
    <div class="flex flex-wrap items-end justify-between gap-2">
      <div><h2 class="text-xl font-bold text-slate-900">Task Assignments</h2><p class="text-sm text-slate-500">Tasks assigned across the team. Everyone can update the status of their own tasks.</p></div>
      ${can('tasks', 'create') ? '<button type="button" onclick="openTaskDialog()" class="px-4 py-2 rounded-lg bg-blue-900 hover:bg-blue-800 text-white text-sm font-semibold">＋ Assign task</button>' : ''}
    </div>
    <div class="inline-flex rounded-lg border border-slate-300 overflow-hidden text-sm" role="tablist">
      ${[['mine', `Assigned to me (${all.filter(t => t.assigned_to === me && tkOpen(t)).length})`], ['byme', 'Assigned by me'], ...(can('tasks', 'view') ? [['all', 'All tasks']] : [])].map(([k, l]) =>
        `<button type="button" role="tab" aria-selected="${tkState.scope === k}" onclick="tkState.scope='${k}'; tkState.who=''; renderTasksPage()" class="px-4 py-2 font-semibold ${tkState.scope === k ? 'bg-blue-900 text-white' : 'bg-white text-slate-700 hover:bg-slate-50'}">${l}</button>`).join('')}
    </div>
    <div class="grid grid-cols-2 lg:grid-cols-4 gap-3">
      ${stat('Open & in progress', scoped.filter(tkOpen).length, 'text-blue-800', 'active')}
      ${stat('Overdue', scoped.filter(tkOverdue).length, scoped.some(tkOverdue) ? 'text-red-700' : 'text-slate-900', 'overdue')}
      ${stat('Done (last 30 days)', scoped.filter(t => t.status === 'Done' && String(t.completed_at).slice(0, 10) >= d30).length, 'text-emerald-700', 'Done')}
      ${stat('All', scoped.length, 'text-slate-900', '')}
    </div>
    <div class="bg-white rounded-xl border border-slate-200 shadow-sm">
      <div class="flex flex-wrap gap-2 p-3 border-b border-slate-200">
        <input type="search" value="${esc(tkState.q)}" placeholder="Search tasks…" onchange="tkState.q=this.value; renderTasksPage()" class="${sel} flex-1 min-w-[180px]" aria-label="Search tasks">
        <select class="${sel}" onchange="tkState.status=this.value; renderTasksPage()" aria-label="Status"><option value="active" ${tkState.status === 'active' ? 'selected' : ''}>Open &amp; in progress</option>
          <option value="overdue" ${tkState.status === 'overdue' ? 'selected' : ''}>Overdue</option>${TASK_STATUSES.map(s => `<option ${tkState.status === s ? 'selected' : ''}>${s}</option>`).join('')}<option value="" ${tkState.status === '' ? 'selected' : ''}>All statuses</option></select>
        <select class="${sel}" onchange="tkState.priority=this.value; renderTasksPage()" aria-label="Priority"><option value="">Any priority</option>${TASK_PRIORITIES.map(s => `<option ${tkState.priority === s ? 'selected' : ''}>${s}</option>`).join('')}</select>
        ${tkState.scope === 'mine' ? '' : `<select class="${sel}" onchange="tkState.who=this.value; renderTasksPage()" aria-label="Assigned to"><option value="">Everyone</option>${people.map(p => `<option value="${esc(p)}" ${tkState.who === p ? 'selected' : ''}>${esc(tkName(p))}</option>`).join('')}</select>`}
      </div>
      ${tkTable(list, { hideTo: tkState.scope === 'mine', hideBy: tkState.scope === 'byme', empty: tkState.scope === 'mine' ? 'Nothing assigned to you here. 🎉' : 'No tasks match these filters.' })}
    </div></div>`;
}

// ---------- Dashboard: "My tasks" ----------
async function renderMyTasksPanel() {
  const slot = document.getElementById('my-tasks-slot');
  if (!slot || !currentUser) return;
  if (!tasksCache || Date.now() - tasksLoadedAt > 60000) await loadTasks();
  const mine = tkSort((tasksCache || []).filter(t => t.assigned_to === currentUser.user_id && tkOpen(t)));
  if (!mine.length) { slot.innerHTML = ''; return; }
  const over = mine.filter(tkOverdue).length;
  slot.innerHTML = `<section id="my-tasks" class="bg-white rounded-xl border border-slate-200 overflow-hidden mb-5">
    <div class="px-4 py-3 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2">
      <h3 class="font-bold text-slate-800">✅ My tasks <span class="text-sm font-normal text-slate-500">(${mine.length} open${over ? `, <span class="text-red-700 font-semibold">${over} overdue</span>` : ''})</span></h3>
      <button type="button" onclick="tkState.scope='mine'; tkState.status='active'; ${canOpenTab('tasks') ? "sbGo('tasks')" : "renderMyTasksPanel()"}" class="text-xs font-semibold text-blue-800 hover:underline ${canOpenTab('tasks') ? '' : 'hidden'}">Open Task Assignments →</button>
    </div>
    ${tkTable(mine.slice(0, 8), { hideTo: true })}
    ${mine.length > 8 ? `<p class="px-4 py-2 text-xs text-slate-500">+${mine.length - 8} more</p>` : ''}
  </section>`;
}

// Bell: open tasks assigned to me that are new, due soon or overdue.
(function hookTaskNotifications() {
  if (typeof buildNotifications !== 'function') return;
  const orig = buildNotifications;
  window.buildNotifications = async function () {
    const items = await orig();
    try {
      if (!tasksCache || Date.now() - tasksLoadedAt > 60000) await loadTasks();
      const today = localDateStr(), soon = addDays(today, 2), week = new Date(Date.now() - 7 * 864e5).toISOString();
      (tasksCache || []).filter(t => t.assigned_to === currentUser.user_id && tkOpen(t)).forEach(t => {
        const due = t.due_date && t.due_date <= soon, isNew = t.created_at >= week && t.assigned_by !== currentUser.user_id;
        if (!due && !isNew && t.priority !== 'Urgent') return;
        items.push({ key: `task:${t.id}:${t.status}:${t.due_date}`, sev: tkOverdue(t) || t.priority === 'Urgent' ? 'high' : 'med', ico: '✅',
          title: tkOverdue(t) ? `Overdue task: ${t.title}` : isNew && !due ? `New task from ${tkName(t.assigned_by)}: ${t.title}` : `Task due ${t.due_date === today ? 'today' : fmtDMY(t.due_date)}: ${t.title}`,
          text: `${t.priority} priority${t.due_date ? ' · due ' + fmtDMY(t.due_date) : ''} · from ${tkName(t.assigned_by)}`,
          when: t.due_date ? notifWhen(t.due_date) : 'New', sort: t.due_date || today,
          open: () => { showView('view-home'); switchHomeTab('my'); setTimeout(() => document.getElementById('my-tasks')?.scrollIntoView({ behavior: 'smooth' }), 300); } });
      });
      const rank = { high: 0, med: 1, info: 2 };
      items.sort((a, b) => rank[a.sev] - rank[b.sev] || String(a.sort).localeCompare(String(b.sort)));
    } catch (_) { /* tasks are optional for the bell */ }
    return items;
  };
})();
