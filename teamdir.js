// ==================== TEAM DIRECTORY (Team Management) ====================
// The operations team from Manage Users (list_team(); needs Team Directory – View): designation, division
// (department), access role, status, contacts and open tasks. "Assign task" opens the task dialog (tasks.js).
// Super Admins also get Edit (opens the user's profile in Manage Users) and Activate / Deactivate.

registerModule({ key: 'team_directory', name: 'Team Directory', category: 'Team Management', description: 'Team members with designation, division, role, contacts and open tasks; Export = CSV download',
  actions: ['view', 'export'], sort: 150, tabs: ['teamdir'] });

const tdState = { team: null, err: '', q: '', desig: '', div: '', role: '', status: 'active', sort: 'name', dir: 1, page: 1, per: 25, open: new Set() };
const TD_COLORS = ['#1d4ed8', '#0f766e', '#7c3aed', '#b45309', '#be123c', '#0369a1', '#4d7c0f', '#9333ea'];
const tdColor = s => TD_COLORS[[...String(s)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % TD_COLORS.length];

async function loadTeam() {
  const { data, error } = await db.rpc('list_team');
  tdState.err = error ? error.message : '';
  tdState.team = error ? [] : (data || []);
}
function tdFiltered() {
  const q = tdState.q.trim().toLowerCase();
  const list = (tdState.team || []).filter(u => {
    if (tdState.status === 'active' && !u.is_active) return false;
    if (tdState.status === 'inactive' && u.is_active) return false;
    if (tdState.desig && (u.designation || '—') !== tdState.desig) return false;
    if (tdState.div && (u.department || '—') !== tdState.div) return false;
    if (tdState.role && u.role !== tdState.role) return false;
    if (q && ![u.full_name, u.user_id, u.employee_id, u.email, u.phone, u.designation, u.department, u.role_name, ...(u.assigned_courses || [])].join(' ').toLowerCase().includes(q)) return false;
    return true;
  });
  const openN = u => (tasksCache || []).filter(t => t.assigned_to === u.user_id && tkOpen(t)).length;
  const key = { name: u => u.full_name.toLowerCase(), desig: u => (u.designation || '~').toLowerCase(), div: u => (u.department || '~').toLowerCase(),
    role: u => u.role_name, status: u => (u.is_active ? 0 : 1), tasks: u => -openN(u) }[tdState.sort];
  return list.sort((a, b) => (key(a) > key(b) ? 1 : key(a) < key(b) ? -1 : 0) * tdState.dir || a.full_name.localeCompare(b.full_name));
}

async function renderTeamDirectory(reload) {
  const box = document.getElementById('home-tab-teamdir');
  if (!box) return;
  if (!tdState.team || reload) {
    if (!tdState.team) box.innerHTML = '<div class="bg-white rounded-xl border border-slate-200 p-8 text-sm text-slate-500">Loading the team…</div>';
    await Promise.all([loadTeam(), loadTasks()]);
  }
  if (tdState.err) { box.innerHTML = `<div class="bg-white rounded-xl border border-red-200 p-6 text-sm text-red-700">${esc(tdState.err)}</div>`; return; }
  const team = tdState.team, rows = tdFiltered();
  const active = team.filter(u => u.is_active);
  const divs = [...new Set(team.map(u => u.department || '—'))].sort();
  const desigs = [...new Set(team.map(u => u.designation || '—'))].sort();
  const roles = [...new Map(team.map(u => [u.role, u.role_name])).entries()].sort((a, b) => a[1].localeCompare(b[1]));
  const openTasks = (tasksCache || []).filter(tkOpen), overdue = openTasks.filter(tkOverdue);
  const pages = Math.max(1, Math.ceil(rows.length / tdState.per));
  tdState.page = Math.min(tdState.page, pages);
  const shown = rows.slice((tdState.page - 1) * tdState.per, tdState.page * tdState.per);
  const sel = 'rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white min-w-0';
  const filtersOn = tdState.q || tdState.desig || tdState.div || tdState.role || tdState.status !== 'active';
  const kpi = (label, v, sub, color, ico) => `<div class="md-kpi"><span><span class="md-k">${label}</span><span class="block text-3xl font-bold mt-1" style="color:${color}">${v}</span>
    <span class="block text-xs text-slate-500 mt-1">${sub}</span></span><span class="md-ico" style="background:${color}1a;color:${color}" aria-hidden="true">${ico}</span></div>`;
  const byDiv = divs.map(d => ({ d, n: active.filter(u => (u.department || '—') === d).length })).filter(x => x.n).sort((a, b) => b.n - a.n);
  const maxDiv = Math.max(1, ...byDiv.map(x => x.n));
  box.innerHTML = `<div class="space-y-4">
    <div class="flex flex-wrap items-end justify-between gap-2">
      <div><h2 class="text-xl font-bold text-slate-900">Team Directory</h2>
        <p class="text-sm text-slate-500">The StudyMEDIC operations team: who does what, how to reach them, and their open tasks.</p></div>
      ${can('tasks', 'create') ? '<button type="button" onclick="openTaskDialog()" class="px-4 py-2 rounded-lg bg-blue-900 hover:bg-blue-800 text-white text-sm font-semibold">✈ Assign task</button>' : ''}
    </div>
    <div class="grid grid-cols-2 xl:grid-cols-6 gap-3">
      ${kpi('Team members', team.length, `${team.length - active.length} inactive`, '#1d4ed8', '👥')}
      ${kpi('Active', active.length, 'Can sign in', '#059669', '✓')}
      ${kpi('Divisions', divs.filter(d => d !== '—').length, divs.includes('—') ? `${team.filter(u => !u.department).length} without a division` : 'All members placed', '#7c3aed', '◫')}
      ${kpi('Open tasks', openTasks.length, overdue.length ? `<span class="text-red-700 font-semibold">${overdue.length} overdue</span>` : 'None overdue', overdue.length ? '#b91c1c' : '#0369a1', '✓')}
      <div class="md-kpi xl:col-span-2 col-span-2 block"><p class="md-k mb-2">Active members by division</p>
        <div class="space-y-1.5">${byDiv.slice(0, 6).map(x => `<button type="button" onclick="tdSet({div: tdState.div === ${esc(JSON.stringify(x.d))} ? '' : ${esc(JSON.stringify(x.d))}})" class="w-full flex items-center gap-2 text-left">
          <span class="w-36 truncate text-xs ${tdState.div === x.d ? 'font-bold text-blue-900' : 'text-slate-700'}">${esc(x.d === '—' ? 'No division' : x.d)}</span>
          <span class="flex-1 h-2 rounded-full bg-slate-100 overflow-hidden"><span class="block h-full rounded-full" style="width:${Math.round(x.n / maxDiv * 100)}%;background:#243D6B"></span></span>
          <span class="w-5 text-right text-xs font-semibold text-slate-700">${x.n}</span></button>`).join('') || '<p class="text-xs text-slate-500">No active members.</p>'}</div></div>
    </div>
    <div class="bg-white rounded-xl border border-slate-200 shadow-sm p-4 space-y-3 md-noprint">
      <div class="flex items-center justify-between gap-2">
        <p class="text-sm font-bold text-slate-900">Search &amp; filter <span class="ml-1 text-xs font-semibold px-2 py-0.5 rounded-full bg-blue-50 text-blue-800">${rows.length} match${rows.length === 1 ? '' : 'es'}</span></p>
        ${filtersOn ? '<button type="button" onclick="tdReset()" class="text-xs font-semibold text-slate-600 hover:text-slate-900">Reset filters</button>' : ''}
      </div>
      <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2">
        <input id="td-q" type="search" value="${esc(tdState.q)}" placeholder="Search name, ID, email, phone…" class="${sel}" oninput="tdState.q=this.value; tdState.page=1; tdKeepFocus()" aria-label="Search team">
        <select class="${sel}" onchange="tdSet({desig:this.value})" aria-label="Designation"><option value="">All designations</option>${desigs.map(d => `<option value="${esc(d)}" ${tdState.desig === d ? 'selected' : ''}>${esc(d === '—' ? 'No designation' : d)}</option>`).join('')}</select>
        <select class="${sel}" onchange="tdSet({div:this.value})" aria-label="Division"><option value="">All divisions</option>${divs.map(d => `<option value="${esc(d)}" ${tdState.div === d ? 'selected' : ''}>${esc(d === '—' ? 'No division' : d)}</option>`).join('')}</select>
        <select class="${sel}" onchange="tdSet({role:this.value})" aria-label="Access role"><option value="">All roles</option>${roles.map(([k, n]) => `<option value="${esc(k)}" ${tdState.role === k ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select>
        <select class="${sel}" onchange="tdSet({status:this.value})" aria-label="Status"><option value="active" ${tdState.status === 'active' ? 'selected' : ''}>Active</option><option value="inactive" ${tdState.status === 'inactive' ? 'selected' : ''}>Inactive</option><option value="" ${tdState.status === '' ? 'selected' : ''}>All statuses</option></select>
      </div>
    </div>
    <div class="flex flex-wrap items-center justify-between gap-2 md-noprint">
      <div class="flex gap-2">
        ${can('team_directory', 'export') ? `<button type="button" onclick="tdDownload()" class="px-3 py-2 rounded-lg border border-blue-200 bg-blue-50 text-blue-800 text-sm font-semibold hover:bg-blue-100">⬇ Download (${rows.length})</button>` : ''}
        <button type="button" onclick="tdPrint()" class="px-3 py-2 rounded-lg border border-slate-300 bg-white text-slate-700 text-sm font-semibold hover:bg-slate-50">🖨 Print</button>
      </div>
      <label class="text-sm text-slate-600 flex items-center gap-2">Rows per page
        <select class="${sel}" onchange="tdSet({per:+this.value})">${[10, 25, 50, 100].map(n => `<option ${tdState.per === n ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
    </div>
    <div class="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
      <div class="overflow-x-auto"><table class="w-full text-sm md-table">
        <thead><tr><th class="w-8"></th>${[['name', 'Member'], ['desig', 'Designation'], ['div', 'Division'], ['role', 'Access role'], ['status', 'Status'], ['tasks', 'Open tasks']].map(([k, l]) =>
          `<th><button type="button" onclick="tdSort('${k}')" class="inline-flex items-center gap-1 uppercase">${l}<span class="text-slate-400">${tdState.sort === k ? (tdState.dir > 0 ? '▲' : '▼') : ''}</span></button></th>`).join('')}
          <th class="text-right">Contacts &amp; actions</th></tr></thead>
        <tbody>${shown.length ? shown.map(tdRow).join('') : '<tr><td colspan="8" class="p-8 text-center text-slate-500">No team members match these filters.</td></tr>'}</tbody>
      </table></div>
      <div class="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-t border-slate-200 text-sm text-slate-600">
        <span>${rows.length ? `${(tdState.page - 1) * tdState.per + 1}–${Math.min(tdState.page * tdState.per, rows.length)} of ${rows.length}` : '0 members'}</span>
        <span class="flex gap-1 md-noprint">
          <button type="button" class="md-pg" ${tdState.page <= 1 ? 'disabled' : ''} onclick="tdSet({page:${tdState.page - 1}})">‹ Prev</button>
          <span class="px-2 py-1">Page ${tdState.page} of ${pages}</span>
          <button type="button" class="md-pg" ${tdState.page >= pages ? 'disabled' : ''} onclick="tdSet({page:${tdState.page + 1}})">Next ›</button></span>
      </div>
    </div></div>`;
}

function tdRow(u) {
  const open = tdState.open.has(u.user_id);
  const mine = (tasksCache || []).filter(t => t.assigned_to === u.user_id);
  const openT = mine.filter(tkOpen), over = openT.filter(tkOverdue).length;
  const tel = String(u.phone || '').replace(/[^0-9+]/g, '');
  const me = u.user_id === currentUser.user_id;
  return `<tr class="md-row ${open ? 'is-open' : ''}" onclick="tdToggle('${esc(u.user_id)}')">
    <td class="text-slate-500"><span class="md-chev ${open ? 'is-open' : ''}" aria-hidden="true">›</span></td>
    <td><div class="flex items-center gap-3">
      <span class="td-avatar ${u.is_active ? '' : 'is-off'}" style="background:${u.is_active ? tdColor(u.user_id) : '#94a3b8'}">${esc(accInitials(u.full_name))}</span>
      <button type="button" class="text-left min-w-0" aria-expanded="${open}" onclick="event.stopPropagation(); tdToggle('${esc(u.user_id)}')">
        <span class="block font-semibold text-blue-900">${esc(u.full_name)}${me ? ' <span class="text-xs font-normal text-slate-400">(you)</span>' : ''}</span>
        <span class="block text-[11px] font-mono text-slate-500">${esc(u.user_id)}${u.employee_id ? ` · ${esc(u.employee_id)}` : ''}</span></button></div></td>
    <td class="text-slate-700">${u.designation ? esc(u.designation) : '<span class="text-slate-400">—</span>'}</td>
    <td class="text-slate-700">${u.department ? esc(u.department) : '<span class="text-slate-400">—</span>'}</td>
    <td><span class="acc-role ${u.role === 'SuperAdmin' ? 'is-admin' : ''}">${esc(u.role_name)}</span></td>
    <td>${u.is_active ? '<span class="acc-pill is-ok">Active</span>' : '<span class="acc-pill is-off">Inactive</span>'}</td>
    <td>${openT.length ? `<span class="font-semibold text-slate-900">${openT.length}</span>${over ? ` <span class="acc-pill is-warn">${over} overdue</span>` : ''}` : '<span class="text-slate-400">—</span>'}</td>
    <td onclick="event.stopPropagation()"><div class="flex justify-end items-center gap-1.5">
      ${u.email ? `<a class="md-contact" href="mailto:${esc(u.email)}" title="${esc(u.email)}" aria-label="Email ${esc(u.full_name)}">${MD_ICO_MAIL}</a>` : `<span class="md-contact is-off" title="No email">${MD_ICO_MAIL}</span>`}
      ${tel ? `<a class="md-contact" href="tel:${esc(tel)}" title="${esc(u.phone)}" aria-label="Call ${esc(u.full_name)}">${MD_ICO_TEL}</a>` : `<span class="md-contact is-off" title="No phone">${MD_ICO_TEL}</span>`}
      ${can('tasks', 'create') && u.is_active ? `<button type="button" onclick="openTaskDialog({to: '${esc(u.user_id)}'})" class="td-assign">✈ Assign task</button>` : ''}
      ${isSuperAdmin() ? `<button type="button" title="Edit in Manage Users" aria-label="Edit ${esc(u.full_name)}" onclick="tdEdit('${esc(u.id)}')" class="tk-btn">✎</button>
        ${me ? '' : `<button type="button" title="${u.is_active ? 'Deactivate' : 'Activate'}" aria-label="${u.is_active ? 'Deactivate' : 'Activate'} ${esc(u.full_name)}" onclick="tdToggleActive('${esc(u.id)}')" class="tk-btn ${u.is_active ? 'is-warn' : 'is-ok'}">${u.is_active ? '⏸' : '▶'}</button>`}` : ''}
    </div></td></tr>
    ${open ? `<tr class="md-detail"><td colspan="8">${tdDetail(u, mine)}</td></tr>` : ''}`;
}

function tdDetail(u, mine) {
  const owns = allBatchesCache.filter(b => b.coordinator_id === u.user_id || b.team_lead_id === u.user_id);
  const running = owns.filter(b => !['Completed', 'Dropped'].includes(b.course_status));
  const tel = String(u.phone || '').replace(/[^0-9+]/g, '');
  const list = tkSort(mine).filter(t => tkOpen(t) || String(t.completed_at || '').slice(0, 10) >= addDays(localDateStr(), -30));
  return `<div class="grid grid-cols-1 lg:grid-cols-3 gap-4 p-4">
    <div>
      <p class="md-sec mb-2">Profile</p>
      <dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-xs">
        <dt class="text-slate-500">Designation</dt><dd class="text-slate-800">${esc(u.designation || '—')}</dd>
        <dt class="text-slate-500">Division</dt><dd class="text-slate-800">${esc(u.department || '—')}</dd>
        <dt class="text-slate-500">Access role</dt><dd class="text-slate-800">${esc(u.role_name)}</dd>
        <dt class="text-slate-500">Employee ID</dt><dd class="text-slate-800">${esc(u.employee_id || '—')}</dd>
        <dt class="text-slate-500">Email</dt><dd class="break-all">${u.email ? `<a class="text-blue-800 hover:underline" href="mailto:${esc(u.email)}">${esc(u.email)}</a>` : '—'}</dd>
        <dt class="text-slate-500">Phone</dt><dd>${u.phone ? `<a class="text-blue-800 hover:underline" href="tel:${esc(tel)}">${esc(u.phone)}</a>${tel.replace('+', '').length >= 10 ? ` · <a class="text-emerald-700 hover:underline" href="https://wa.me/${esc(tel.replace('+', ''))}" target="_blank" rel="noopener">WhatsApp</a>` : ''}` : '—'}</dd>
        <dt class="text-slate-500">Courses</dt><dd class="text-slate-800">${(u.assigned_courses || []).length ? u.assigned_courses.map(c => `<span class="md-chip mr-1">${esc(c)}</span>`).join('') : '—'}</dd>
        <dt class="text-slate-500">Last sign-in</dt><dd class="text-slate-800">${esc(accWhen(u.last_login_at))}</dd>
      </dl>
      <p class="md-sec mt-4 mb-1.5">Batches (coordinator / team lead)</p>
      ${owns.length ? `<p class="text-xs text-slate-700 mb-1">${running.length} running or upcoming · ${owns.length} in total</p>
        <div class="flex flex-wrap gap-1">${running.slice(0, 10).map(b => `<button type="button" onclick="openBatchWorkspace('${esc(b.id)}')" class="md-chip hover:underline" title="${esc(b.batch_name)}">${esc(b.batch_code)}</button>`).join('')}</div>`
        : '<p class="text-xs text-slate-500">No batches.</p>'}
    </div>
    <div class="lg:col-span-2">
      <div class="flex items-center justify-between mb-2"><p class="md-sec">Tasks <span class="normal-case font-normal text-slate-500">· open, and done in the last 30 days</span></p>
        ${can('tasks', 'create') && u.is_active ? `<button type="button" onclick="openTaskDialog({to: '${esc(u.user_id)}'})" class="td-assign">✈ Assign task</button>` : ''}</div>
      <div class="border border-slate-200 rounded-lg overflow-hidden bg-white">${tkTable(list, { hideTo: true, empty: 'No open tasks.' })}</div>
    </div></div>`;
}

function tdSet(p) { Object.assign(tdState, p); if (!('page' in p)) tdState.page = 1; renderTeamDirectory(); }
function tdReset() { Object.assign(tdState, { q: '', desig: '', div: '', role: '', status: 'active', page: 1 }); renderTeamDirectory(); }
function tdSort(k) { if (tdState.sort === k) tdState.dir *= -1; else { tdState.sort = k; tdState.dir = 1; } renderTeamDirectory(); }
function tdToggle(id) { if (tdState.open.has(id)) tdState.open.delete(id); else tdState.open.add(id); renderTeamDirectory(); }
let __tdT = null;
function tdKeepFocus() {
  clearTimeout(__tdT);
  __tdT = setTimeout(() => {
    const el = document.getElementById('td-q'), pos = el ? el.selectionStart : null;
    renderTeamDirectory();
    const n = document.getElementById('td-q');
    if (n) { n.focus(); if (pos !== null) n.setSelectionRange(pos, pos); }
  }, 150);
}
async function tdEdit(id) {
  sbGo('access');
  await renderAccessPage(true);
  accState.tab = 'users'; accState.pTab = 'personal';
  renderAccessPage();
  accOpenProfile(id);
}
async function tdToggleActive(id) {
  const u = (tdState.team || []).find(x => x.id === id);
  if (!u) return;
  const ok = await accDialog({ title: u.is_active ? `Deactivate ${u.full_name}?` : `Activate ${u.full_name}?`, ok: u.is_active ? 'Deactivate' : 'Activate', danger: u.is_active,
    body: `<p class="text-sm text-slate-700">${u.is_active ? 'They will be signed out at once and can\'t sign in until activated again. Their batches, tasks and history stay.' : 'They will be able to sign in again.'}</p>` });
  if (!ok) return;
  const { error } = await db.rpc('admin_set_user_active', { p_id: id, p_active: !u.is_active });
  if (error) return accToast(error.message, 'err');
  accToast(`${u.full_name} ${u.is_active ? 'deactivated' : 'activated'}.`);
  if (typeof accState !== 'undefined') accState.loaded = false;
  renderTeamDirectory(true);
}
function tdDownload() {
  if (!can('team_directory', 'export')) return;
  const out = [['User ID', 'Name', 'Employee ID', 'Designation', 'Division', 'Access role', 'Status', 'Email', 'Phone', 'Courses', 'Open tasks', 'Overdue tasks', 'Last sign-in']];
  tdFiltered().forEach(u => {
    const t = (tasksCache || []).filter(x => x.assigned_to === u.user_id && tkOpen(x));
    out.push([u.user_id, u.full_name, u.employee_id || '', u.designation || '', u.department || '', u.role_name, u.is_active ? 'Active' : 'Inactive', u.email || '', u.phone || '',
      (u.assigned_courses || []).join(', '), t.length, t.filter(tkOverdue).length, u.last_login_at ? accWhen(u.last_login_at) : '']);
  });
  downloadCsv(`team-directory_${localDateStr()}.csv`, out);
}
function tdPrint() {
  document.body.classList.add('td-printing');
  const done = () => { document.body.classList.remove('td-printing'); window.removeEventListener('afterprint', done); };
  window.addEventListener('afterprint', done);
  window.print();
  setTimeout(done, 1500);
}
