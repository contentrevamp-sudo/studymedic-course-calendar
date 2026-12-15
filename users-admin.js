// ==================== MANAGE USERS: users, roles & permissions, access audit log (Super Admin) ====================
// Three tabs:
//   1. User Management        – people, their role, courses, status, last sign-in; profile with
//                                Personal information / Role assignment / Module permissions (individual grants & restrictions)
//   2. Roles & Permissions    – create / edit / duplicate / delete roles; permission matrix built from the module registry
//   3. Access Audit Log       – every access-control change (written by the database, read-only)
// Everything here calls Super-Admin-only database functions (admin_*); the database checks the caller again.

registerModule({ key: 'users', name: 'User & Access Management', category: 'Admin', description: 'Users, roles and permissions. Super Admin only.', actions: ['view', 'create', 'edit', 'delete'], sort: 140, adminOnly: true, tabs: ['access'] });

const ACC_TABS = [['users', 'User Management'], ['roles', 'Roles & Permissions'], ['audit', 'Access Audit Log']];
const ACC_SCOPE_LABEL = { all: 'All batches', assigned: 'Own batches & assigned courses' };
const accState = {
  tab: 'users', loaded: false, loading: false, err: '', users: [], modules: [], roles: [],
  q: '', role: '', status: '',
  profile: null, pTab: 'personal', pDraft: null, pOver: null, pCatsClosed: new Set(),
  roleSel: null, roleDraft: null, roleCatsClosed: new Set(),
  audit: null, auditLoading: false, auditF: { q: '', from: '', to: '', role: '', user: '', type: '' }, auditOpen: new Set(), auditLimit: 200
};

// ---------- helpers ----------
const accRole = k => accState.roles.find(r => r.key === k);
const accUser = id => accState.users.find(u => u.id === id);
const accRoleName = k => (accRole(k) || {}).name || ROLE_NAMES[k] || k || '';
const accInitials = n => String(n || '?').trim().split(/\s+/).slice(0, 2).map(w => w[0]).join('').toUpperCase();
const accPermKey = (m, a) => `${m}:${a}`;
const accGrantable = m => !m.admin_only;
function accWhen(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  if (isNaN(d)) return '—';
  const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return `${fmtDMY(iso)} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
function accAgo(ts) {
  if (!ts) return 'Never';
  const m = Math.round((Date.now() - new Date(ts).getTime()) / 60000);
  if (m < 2) return 'Just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60); if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24); if (d < 31) return `${d} day${d === 1 ? '' : 's'} ago`;
  return accWhen(ts).slice(0, 11);
}
function accCategories() {
  const cats = [];
  [...accState.modules].sort((a, b) => a.sort - b.sort || a.name.localeCompare(b.name)).forEach(m => {
    let c = cats.find(x => x.name === m.category);
    if (!c) cats.push(c = { name: m.category, mods: [] });
    c.mods.push(m);
  });
  return cats;
}
const accRolePerms = key => (key === 'SuperAdmin' ? null : ((accRole(key) || {}).perms || {}));
function accRoleHas(roleKey, m, a) {
  if (roleKey === 'SuperAdmin') return true;
  const p = accRolePerms(roleKey) || {};
  return Array.isArray(p[m]) && p[m].includes(a);
}
// Effective permission for a user, given a map of overrides (key → true/false).
function accEffective(u, over, m, a) {
  if (u.role === 'SuperAdmin') return true;
  const mod = accState.modules.find(x => x.key === m);
  if (!mod || mod.admin_only || !mod.actions.includes(a)) return false;
  const k = accPermKey(m, a);
  return over.has(k) ? over.get(k) : accRoleHas(u.role, m, a);
}
const accOverMap = u => new Map((u.overrides || []).map(o => [accPermKey(o.module, o.action), !!o.allowed]));
function accUserSummary(u) {
  if (u.role === 'SuperAdmin') return { full: true, mods: accState.modules.length, ex: 0 };
  const over = accOverMap(u);
  const mods = accState.modules.filter(m => accEffective(u, over, m.key, 'view')).length;
  return { full: false, mods, ex: over.size };
}

function accToast(msg, kind = 'ok') {
  let box = document.getElementById('acc-toasts');
  if (!box) { box = document.createElement('div'); box.id = 'acc-toasts'; box.className = 'acc-toasts'; box.setAttribute('role', 'status'); document.body.appendChild(box); }
  const t = document.createElement('div');
  t.className = `acc-toast ${kind === 'err' ? 'is-err' : ''}`;
  t.textContent = (kind === 'err' ? '⚠ ' : '✓ ') + msg;
  box.appendChild(t);
  setTimeout(() => { t.classList.add('is-out'); setTimeout(() => t.remove(), 300); }, kind === 'err' ? 6000 : 3200);
}

// Confirmation / form dialog. Resolves true (or the form values) on OK, false on cancel.
function accDialog({ title, body, ok = 'Confirm', danger = false, form = false }) {
  return new Promise(resolve => {
    const wrap = document.createElement('div');
    wrap.className = 'acc-dialog-wrap';
    wrap.innerHTML = `<div class="acc-dialog" role="dialog" aria-modal="true" aria-label="${esc(title)}">
      <h3 class="text-base font-bold text-slate-900">${esc(title)}</h3>
      <form class="mt-3 space-y-3">${body}
        <p class="acc-dialog-err text-xs font-semibold text-red-700 hidden"></p>
        <div class="flex justify-end gap-2 pt-2">
          <button type="button" data-x class="px-4 py-2 rounded-lg border border-slate-300 text-sm font-semibold text-slate-700 hover:bg-slate-50">Cancel</button>
          <button type="submit" class="px-4 py-2 rounded-lg text-sm font-semibold text-white ${danger ? 'bg-red-600 hover:bg-red-700' : 'bg-blue-900 hover:bg-blue-800'}">${esc(ok)}</button>
        </div></form></div>`;
    const done = v => { wrap.remove(); document.removeEventListener('keydown', onKey, true); resolve(v); };
    const onKey = e => { if (e.key === 'Escape') { e.stopPropagation(); done(false); } };
    wrap.addEventListener('click', e => { if (e.target === wrap || e.target.closest('[data-x]')) done(false); });
    wrap.querySelector('form').addEventListener('submit', e => {
      e.preventDefault();
      if (!form) return done(true);
      const vals = Object.fromEntries(new FormData(e.target).entries());
      e.target.querySelectorAll('input[type=checkbox][name]').forEach(c => { vals[c.name] = vals[c.name] !== undefined; });
      const err = typeof form === 'function' ? form(vals) : '';
      if (err) { const p = wrap.querySelector('.acc-dialog-err'); p.textContent = err; p.classList.remove('hidden'); return; }
      done(vals);
    });
    document.addEventListener('keydown', onKey, true);
    document.body.appendChild(wrap);
    (wrap.querySelector('input:not([readonly]), select, textarea') || wrap.querySelector('button[type=submit]')).focus();
  });
}

async function accRpc(fn, args) {
  const { data, error } = await db.rpc(fn, args);
  if (error) { accToast(error.message.replace(/^.*?ERROR:\s*/, ''), 'err'); return null; }
  if (data && data.ok === false) { accToast(data.error || 'Could not save.', 'err'); return null; }
  return data ?? true;
}

// ---------- loading ----------
async function accLoad(keep = true) {
  accState.loading = true;
  await syncModuleRegistry();   // newly added modules appear (with no access) before the matrix is drawn
  const [u, st] = await Promise.all([db.rpc('admin_list_users'), db.rpc('admin_rbac_state')]);
  accState.loading = false;
  if (u.error || st.error) { accState.err = (u.error || st.error).message; return false; }
  accState.err = '';
  accState.users = (u.data || []).map(x => ({ ...x, assigned_courses: x.assigned_courses || [], overrides: x.overrides || [] }));
  accState.modules = st.data.modules || [];
  accState.roles = st.data.roles || [];
  accState.roles.forEach(r => { ROLE_NAMES[r.key] = r.name; });
  accState.loaded = true;
  if (!keep) { accState.pDraft = null; accState.roleDraft = null; }
  return true;
}

async function renderAccessPage(reload = false) {
  const box = document.getElementById('home-tab-access');
  if (!isSuperAdmin()) { box.innerHTML = accessDeniedHtml('access'); return; }
  if (!accState.loaded || reload) {
    if (!accState.loaded) box.innerHTML = '<div class="bg-white rounded-xl border border-slate-200 p-8 text-sm text-slate-500">Loading users and permissions…</div>';
    await accLoad();
  }
  if (accState.err) { box.innerHTML = `<div class="bg-white rounded-xl border border-red-200 p-6 text-sm text-red-700">${esc(accState.err)}</div>`; return; }
  box.innerHTML = `
    <div class="acc-page space-y-4">
      <div class="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 class="text-xl font-bold text-slate-900">User &amp; Access Management</h2>
          <p class="text-sm text-slate-500">Who can sign in, what each role can do, and individual exceptions. Every change is recorded in the Access Audit Log.</p>
        </div>
        <button type="button" onclick="renderAccessPage(true)" class="px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50">↻ Refresh</button>
      </div>
      <div class="acc-tabs" role="tablist">${ACC_TABS.map(([k, l]) => `
        <button type="button" role="tab" aria-selected="${accState.tab === k}" class="acc-tab ${accState.tab === k ? 'is-on' : ''}" onclick="accSwitch('${k}')">${l}${k === 'users' ? ` <span class="acc-count">${accState.users.length}</span>` : k === 'roles' ? ` <span class="acc-count">${accState.roles.length}</span>` : ''}</button>`).join('')}
      </div>
      <div id="acc-body"></div>
    </div>`;
  accRenderBody();
}

function accSwitch(tab) {
  if (accState.tab === 'roles' && tab !== 'roles' && accRoleDirty() && !confirm('Discard the unsaved changes to this role?')) return;
  accState.tab = tab;
  if (tab !== 'roles') accState.roleDraft = null;
  renderAccessPage();
}
function accRenderBody() {
  const b = document.getElementById('acc-body');
  if (!b) return;
  if (accState.tab === 'users') b.innerHTML = accUsersHtml();
  else if (accState.tab === 'roles') b.innerHTML = accRolesHtml();
  else { b.innerHTML = accAuditHtml(); if (!accState.audit && !accState.auditLoading) accLoadAudit(); }
}

// =============== TAB 1: USER MANAGEMENT ===============
function accUsersHtml() {
  const us = accState.users;
  const active = us.filter(u => u.is_active).length;
  const byRole = accState.roles.map(r => ({ r, n: us.filter(u => u.role === r.key).length })).filter(x => x.n > 0);
  const max = Math.max(1, ...byRole.map(x => x.n));
  return `
    <div class="grid grid-cols-2 lg:grid-cols-4 gap-3">
      ${accStat('Total users', us.length, 'Everyone with an account')}
      ${accStat('Active', active, 'Can sign in', 'text-emerald-700')}
      ${accStat('Inactive', us.length - active, 'Deactivated accounts', us.length - active ? 'text-red-700' : '')}
      <div class="acc-card p-4">
        <p class="acc-k">Users by role</p>
        <div class="mt-2 space-y-1.5">${byRole.map(x => `
          <button type="button" class="w-full flex items-center gap-2 text-left" onclick="accState.role='${esc(x.r.key)}'; accRenderBody()">
            <span class="w-28 truncate text-xs text-slate-700">${esc(x.r.name)}</span>
            <span class="flex-1 h-2 rounded-full bg-slate-100 overflow-hidden"><span class="block h-full bg-blue-800/70" style="width:${Math.round(x.n / max * 100)}%"></span></span>
            <span class="w-5 text-right text-xs font-semibold text-slate-700">${x.n}</span></button>`).join('')}</div>
      </div>
    </div>
    <div class="acc-card">
      <div class="flex flex-wrap items-center gap-2 p-3 border-b border-slate-200">
        <input id="acc-q" type="search" value="${esc(accState.q)}" placeholder="Search name, user ID, employee ID, email, phone, course…" oninput="accState.q=this.value; accRenderUserList()"
          class="flex-1 min-w-[200px] rounded-lg border border-slate-300 px-3 py-2 text-sm" aria-label="Search users">
        <select onchange="accState.role=this.value; accRenderUserList()" class="rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white" aria-label="Filter by role">
          <option value="">All roles</option>${accState.roles.map(r => `<option value="${esc(r.key)}" ${accState.role === r.key ? 'selected' : ''}>${esc(r.name)}</option>`).join('')}</select>
        <select onchange="accState.status=this.value; accRenderUserList()" class="rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white" aria-label="Filter by status">
          <option value="">Any status</option><option value="active" ${accState.status === 'active' ? 'selected' : ''}>Active</option>
          <option value="inactive" ${accState.status === 'inactive' ? 'selected' : ''}>Inactive</option><option value="exceptions" ${accState.status === 'exceptions' ? 'selected' : ''}>With individual permissions</option></select>
        <button type="button" onclick="accAddUser()" class="px-4 py-2 rounded-lg bg-blue-900 hover:bg-blue-800 text-white text-sm font-semibold">＋ Add user</button>
      </div>
      <div id="acc-user-list">${accUserListHtml()}</div>
    </div>`;
}
const accStat = (k, v, sub, cls = '') => `<div class="acc-card p-4"><p class="acc-k">${k}</p><p class="text-3xl font-bold mt-1 ${cls || 'text-slate-900'}">${v}</p><p class="text-xs text-slate-500 mt-1">${sub}</p></div>`;

function accFilteredUsers() {
  const q = accState.q.trim().toLowerCase();
  return accState.users.filter(u => {
    if (accState.role && u.role !== accState.role) return false;
    if (accState.status === 'active' && !u.is_active) return false;
    if (accState.status === 'inactive' && u.is_active) return false;
    if (accState.status === 'exceptions' && !(u.overrides || []).length) return false;
    if (!q) return true;
    return [u.full_name, u.user_id, u.employee_id, u.email, u.phone, u.designation, accRoleName(u.role), u.department, ...(u.assigned_courses || [])].join(' ').toLowerCase().includes(q);
  });
}
function accRenderUserList() { const el = document.getElementById('acc-user-list'); if (el) el.innerHTML = accUserListHtml(); }
function accCoursesText(u) {
  const c = u.assigned_courses || [];
  if (c.length) return c.join(', ');
  const r = accRole(u.role);
  return u.role === 'SuperAdmin' || (r && r.data_scope === 'all') ? 'All courses' : 'Own batches only';
}
function accUserListHtml() {
  const rows = accFilteredUsers();
  if (!rows.length) return '<p class="p-6 text-sm text-slate-500 text-center">No users match these filters.</p>';
  return `<div class="overflow-x-auto"><table class="w-full text-sm acc-table">
    <thead><tr><th>User</th><th>Role</th><th>Courses</th><th>Status</th><th>Last sign-in</th><th>Access</th><th class="sr-only">Open</th></tr></thead>
    <tbody>${rows.map(u => {
      const s = accUserSummary(u);
      return `<tr class="acc-row" tabindex="0" onclick="accOpenProfile('${u.id}')" onkeydown="if(event.key==='Enter')accOpenProfile('${u.id}')">
        <td><div class="flex items-center gap-3"><span class="acc-avatar ${u.is_active ? '' : 'is-off'}">${esc(accInitials(u.full_name))}</span>
          <div class="min-w-0"><div class="font-semibold text-slate-900 truncate">${esc(u.full_name)}${u.id === currentUser.id ? ' <span class="text-xs font-normal text-slate-400">(you)</span>' : ''}</div>
          <div class="text-xs font-mono text-blue-800">${esc(u.user_id)}${u.employee_id ? ` <span class="font-sans text-slate-500">· Emp ${esc(u.employee_id)}</span>` : ''}${u.designation || u.department ? ` <span class="font-sans text-slate-500">· ${esc([u.designation, u.department].filter(Boolean).join(', '))}</span>` : ''}</div>
          ${u.email || u.phone ? `<div class="text-[11px] text-slate-500 truncate">${[u.email, u.phone].filter(Boolean).map(esc).join(' · ')}</div>` : ''}</div></div></td>
        <td><span class="acc-role ${u.role === 'SuperAdmin' ? 'is-admin' : ''}">${esc(accRoleName(u.role))}</span></td>
        <td class="text-xs text-slate-600 max-w-[180px] truncate" title="${esc(accCoursesText(u))}">${esc(accCoursesText(u))}</td>
        <td>${u.is_active ? (u.locked ? '<span class="acc-pill is-warn">Locked</span>' : '<span class="acc-pill is-ok">Active</span>') : '<span class="acc-pill is-off">Inactive</span>'}</td>
        <td class="text-xs text-slate-600" title="${esc(accWhen(u.last_login_at))}">${esc(accAgo(u.last_login_at))}</td>
        <td class="text-xs">${s.full ? '<span class="font-semibold text-emerald-700">Full access</span>' : `${s.mods} of ${accState.modules.length - 1} modules`}
          ${s.ex ? `<span class="acc-pill is-ex ml-1">${s.ex} exception${s.ex === 1 ? '' : 's'}</span>` : ''}</td>
        <td class="text-right text-slate-400">›</td></tr>`;
    }).join('')}</tbody></table></div>`;
}

async function accAddUser() {
  const courses = Object.keys(COURSE_STREAMS_MAP).sort();
  const v = await accDialog({
    title: 'Add user', ok: 'Create user',
    body: `
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <label class="acc-lbl">User ID<input name="uid" required placeholder="SM_NAME" class="acc-in uppercase" autocomplete="off"></label>
        <label class="acc-lbl">Full name<input name="name" required class="acc-in" autocomplete="off"></label>
        <label class="acc-lbl">Role<select name="role" class="acc-in bg-white">${accState.roles.map(r => `<option value="${esc(r.key)}" ${r.key === 'Coordinator' ? 'selected' : ''}>${esc(r.name)}</option>`).join('')}</select></label>
        <label class="acc-lbl">Employee ID <span class="font-normal text-slate-400">(optional)</span><input name="emp" class="acc-in uppercase" maxlength="30" autocomplete="off"></label>
        <label class="acc-lbl">Email <span class="font-normal text-slate-400">(optional)</span><input name="email" type="email" class="acc-in" autocomplete="off" placeholder="name@studymedic.com"></label>
        <label class="acc-lbl">Phone number <span class="font-normal text-slate-400">(optional)</span><input name="phone" type="tel" class="acc-in" autocomplete="off" placeholder="+91 98765 43210"></label>
        <label class="acc-lbl">Designation <span class="font-normal text-slate-400">(optional)</span><input name="desig" class="acc-in" placeholder="e.g. Operations Coordinator"></label>
        <label class="acc-lbl">Division / department <span class="font-normal text-slate-400">(optional)</span><input name="dept" class="acc-in" placeholder="e.g. Operations Team"></label>
        <label class="acc-lbl sm:col-span-2">Initial password<input name="pw" required minlength="8" class="acc-in font-mono" value="${accGenPassword()}"></label>
      </div>
      <fieldset><legend class="acc-lbl">Assigned courses <span class="font-normal text-slate-400">(optional)</span></legend>
        <div class="flex flex-wrap gap-1.5 mt-1">${courses.map(c => `<label class="acc-chip"><input type="checkbox" name="c_${esc(c)}"> ${esc(c)}</label>`).join('') || '<span class="text-xs text-slate-500">No courses in the list yet.</span>'}</div></fieldset>
      <p class="text-xs text-slate-500">They get the role's permissions. Individual exceptions can be added after creating the user.</p>`,
    form: f => (!/^[A-Za-z0-9_.-]{3,40}$/.test((f.uid || '').trim()) ? 'User ID: 3–40 letters, numbers or _ (e.g. SM_ATHULYA).' : (f.pw || '').length < 8 ? 'Password must be at least 8 characters.' : accContactError(f.email, f.phone))
  });
  if (!v) return;
  const res = await accRpc('admin_create_user', {
    p_user_id: v.uid.trim().toUpperCase(), p_full_name: v.name.trim(), p_role: v.role,
    p_courses: courses.filter(c => v['c_' + c]), p_password: v.pw, p_department: v.dept || null,
    p_email: (v.email || '').trim() || null, p_phone: (v.phone || '').trim() || null, p_employee_id: (v.emp || '').trim() || null,
    p_designation: (v.desig || '').trim() || null
  });
  if (!res) return;
  accToast(`User ${v.uid.trim().toUpperCase()} created. Share the initial password with them privately.`);
  await accLoad();
  accRenderBody();
  if (res.id) accOpenProfile(res.id);
}
// Same checks as the database (so the message shows before saving).
function accContactError(email, phone) {
  email = (email || '').trim(); phone = (phone || '').trim();
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return 'Please enter a valid email address.';
  if (phone && !/^\+?[0-9][0-9 ()-]{5,19}$/.test(phone)) return 'Please enter a valid phone number (digits, spaces, + and - only).';
  return '';
}
function accGenPassword() {
  const a = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  const r = new Uint32Array(12); crypto.getRandomValues(r);
  return 'Sm' + [...r].map(x => a[x % a.length]).join('') + '!';
}

// ---------- user profile (drawer) ----------
function accOpenProfile(id) {
  const u = accUser(id);
  if (!u) return;
  accState.profile = id;
  accState.pDraft = { full_name: u.full_name, department: u.department || '', courses: [...(u.assigned_courses || [])], role: u.role,
    email: u.email || '', phone: u.phone || '', employee_id: u.employee_id || '', designation: u.designation || '' };
  accState.pOver = accOverMap(u);
  if (!accState.pTab) accState.pTab = 'personal';
  accRenderProfile();
}
function accCloseProfile(force = false) {
  if (!force && accProfileDirty() && !confirm('Discard the unsaved changes for this user?')) return;
  accState.profile = null;
  document.getElementById('acc-drawer')?.remove();
  document.removeEventListener('keydown', accDrawerKey, true);
}
function accDrawerKey(e) { if (e.key === 'Escape' && !document.querySelector('.acc-dialog-wrap')) accCloseProfile(); }
function accPermsDirty() {
  const u = accUser(accState.profile);
  if (!u || !accState.pOver) return false;
  const a = accOverMap(u), b = accState.pOver;
  return a.size !== b.size || [...a].some(([k, v]) => b.get(k) !== v);
}
function accDetailsDirty() {
  const u = accUser(accState.profile), d = accState.pDraft;
  if (!u || !d) return false;
  return d.full_name.trim() !== u.full_name || (d.department || '') !== (u.department || '') ||
    d.designation.trim() !== (u.designation || '') || d.email.trim().toLowerCase() !== (u.email || '') || d.phone.trim() !== (u.phone || '') || d.employee_id.trim().toUpperCase() !== (u.employee_id || '') ||
    [...d.courses].sort().join('|') !== [...(u.assigned_courses || [])].sort().join('|');
}
const accProfileDirty = () => accPermsDirty() || accDetailsDirty() || (accState.pDraft && accState.pDraft.role !== (accUser(accState.profile) || {}).role);

function accRenderProfile() {
  const u = accUser(accState.profile);
  if (!u) return accCloseProfile(true);
  let dr = document.getElementById('acc-drawer');
  if (!dr) {
    dr = document.createElement('div');
    dr.id = 'acc-drawer';
    dr.className = 'acc-drawer-wrap';
    dr.innerHTML = '<aside class="acc-drawer is-new" role="dialog" aria-modal="true"></aside>';
    dr.addEventListener('click', e => { if (e.target === dr) accCloseProfile(); });
    document.body.appendChild(dr);
    document.addEventListener('keydown', accDrawerKey, true);
  } else dr.querySelector('.acc-drawer').classList.remove('is-new');
  // Re-render inside the same panel (no slide-in again) and keep the scroll position.
  const aside = dr.querySelector('.acc-drawer');
  const prevBody = aside.querySelector('.acc-drawer-body');
  const keepScroll = prevBody && aside.dataset.user === u.id && aside.dataset.tab === accState.pTab ? prevBody.scrollTop : 0;
  aside.dataset.user = u.id; aside.dataset.tab = accState.pTab;
  aside.setAttribute('aria-label', `User profile: ${u.full_name}`);
  const me = u.id === currentUser.id;
  const tabs = [['personal', '1. Personal information'], ['role', '2. Role assignment'], ['perms', '3. Module permissions']];
  aside.innerHTML = `
    <div class="acc-drawer-head">
      <div class="flex items-start gap-3 min-w-0">
        <span class="acc-avatar is-lg ${u.is_active ? '' : 'is-off'}">${esc(accInitials(u.full_name))}</span>
        <div class="min-w-0">
          <h3 class="text-lg font-bold text-slate-900 truncate">${esc(u.full_name)}</h3>
          <p class="text-xs"><span class="font-mono text-blue-800">${esc(u.user_id)}</span> · <span class="acc-role ${u.role === 'SuperAdmin' ? 'is-admin' : ''}">${esc(accRoleName(u.role))}</span>
            ${u.is_active ? (u.locked ? '<span class="acc-pill is-warn">Locked</span>' : '<span class="acc-pill is-ok">Active</span>') : '<span class="acc-pill is-off">Inactive</span>'}</p>
          ${u.employee_id || u.email || u.phone ? `<p class="text-xs text-slate-600 mt-1">${[u.employee_id && 'Emp ID ' + esc(u.employee_id),
            u.email && `<a class="text-blue-800 hover:underline" href="mailto:${esc(u.email)}">${esc(u.email)}</a>`,
            u.phone && `<a class="text-blue-800 hover:underline" href="tel:${esc(u.phone.replace(/[^0-9+]/g, ''))}">${esc(u.phone)}</a>`].filter(Boolean).join(' · ')}</p>` : ''}
          <p class="text-xs text-slate-500 mt-1">Last sign-in: ${esc(accWhen(u.last_login_at))} · Added ${esc(accWhen(u.created_at).slice(0, 11))}</p>
        </div>
      </div>
      <button type="button" onclick="accCloseProfile()" class="acc-x" aria-label="Close">✕</button>
    </div>
    <div class="flex flex-wrap gap-2 px-5 pb-3">
      ${me ? '<span class="text-xs text-slate-500">This is your own account. Ask another Super Admin to change your role or permissions.</span>' : `
      <button type="button" onclick="accResetPassword('${u.id}')" class="acc-btn">🔑 Reset password</button>
      <button type="button" onclick="accToggleActive('${u.id}')" class="acc-btn ${u.is_active ? 'is-danger' : 'is-ok'}">${u.is_active ? 'Deactivate' : 'Activate'}</button>`}
    </div>
    <div class="acc-subtabs" role="tablist">${tabs.map(([k, l]) => `<button type="button" role="tab" aria-selected="${accState.pTab === k}" class="${accState.pTab === k ? 'is-on' : ''}" onclick="accState.pTab='${k}'; accRenderProfile()">${l}</button>`).join('')}</div>
    <div class="acc-drawer-body">${accState.pTab === 'personal' ? accPersonalHtml(u) : accState.pTab === 'role' ? accRoleAssignHtml(u, me) : accUserPermsHtml(u, me)}</div>`;
  aside.querySelector('.acc-drawer-body').scrollTop = keepScroll;
}

function accPersonalHtml(u) {
  const d = accState.pDraft;
  const courses = [...new Set([...Object.keys(COURSE_STREAMS_MAP), ...d.courses])].sort();
  const r = accRole(u.role);
  return `<div class="space-y-4">
    <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
      <label class="acc-lbl">Full name<input class="acc-in" value="${esc(d.full_name)}" oninput="accState.pDraft.full_name=this.value"></label>
      <label class="acc-lbl">User ID<input class="acc-in font-mono bg-slate-50" value="${esc(u.user_id)}" readonly title="User IDs can't be changed: batches and history refer to them."></label>
      <label class="acc-lbl">Employee ID<input class="acc-in uppercase" maxlength="30" value="${esc(d.employee_id)}" oninput="accState.pDraft.employee_id=this.value"></label>
      <label class="acc-lbl">Designation<input class="acc-in" value="${esc(d.designation)}" placeholder="e.g. Sr. Operations Coordinator" oninput="accState.pDraft.designation=this.value"></label>
      <label class="acc-lbl">Division / department<input class="acc-in" value="${esc(d.department)}" placeholder="e.g. Operations Team" oninput="accState.pDraft.department=this.value"></label>
      <label class="acc-lbl">Email<input type="email" class="acc-in" value="${esc(d.email)}" placeholder="name@studymedic.com" oninput="accState.pDraft.email=this.value"></label>
      <label class="acc-lbl">Phone number<input type="tel" class="acc-in" value="${esc(d.phone)}" placeholder="+91 98765 43210" oninput="accState.pDraft.phone=this.value"></label>
    </div>
    <fieldset><legend class="acc-lbl">Assigned courses</legend>
      <p class="text-xs text-slate-500 mb-2">${r && r.data_scope === 'assigned'
        ? 'This role edits its own batches plus batches of the courses ticked here.'
        : 'This role already works on every batch; courses here are for reference.'}</p>
      <div class="flex flex-wrap gap-1.5">${courses.map(c => `<label class="acc-chip"><input type="checkbox" ${d.courses.includes(c) ? 'checked' : ''}
        onchange="accToggleCourse(${esc(JSON.stringify(c))}, this.checked)"> ${esc(c)}</label>`).join('') || '<span class="text-xs text-slate-500">No courses in the list yet.</span>'}</div>
    </fieldset>
    <div class="flex justify-end gap-2 pt-2 border-t border-slate-200">
      <button type="button" onclick="accOpenProfile('${u.id}')" class="acc-btn">Undo changes</button>
      <button type="button" onclick="accSaveDetails()" class="acc-btn is-primary">Save details</button>
    </div></div>`;
}
function accToggleCourse(c, on) {
  const d = accState.pDraft;
  d.courses = on ? [...new Set([...d.courses, c])] : d.courses.filter(x => x !== c);
}
async function accSaveDetails() {
  const u = accUser(accState.profile), d = accState.pDraft;
  if (!d.full_name.trim()) return accToast('Please type the full name.', 'err');
  const cErr = accContactError(d.email, d.phone);
  if (cErr) return accToast(cErr, 'err');
  if (!accDetailsDirty()) return accToast('Nothing to save.');
  // Empty text clears a field; the database keeps a field only when it isn't sent at all.
  const ok = await accRpc('admin_update_user', { p_id: u.id, p_full_name: d.full_name.trim(), p_role: u.role, p_courses: d.courses, p_department: d.department || null,
    p_email: d.email.trim(), p_phone: d.phone.trim(), p_employee_id: d.employee_id.trim(), p_designation: d.designation.trim() });
  if (!ok) return;
  accToast('Details saved.');
  await accReloadKeepProfile();
}

function accRoleAssignHtml(u, me) {
  const d = accState.pDraft;
  const lastAdmin = u.role === 'SuperAdmin' && u.is_active && accState.users.filter(x => x.role === 'SuperAdmin' && x.is_active).length <= 1;
  return `<div class="space-y-3">
    ${me ? '<p class="acc-note">You can\'t change your own role.</p>' : lastAdmin ? '<p class="acc-note">This is the last active Super Admin. Make someone else a Super Admin before changing this role.</p>' : ''}
    <div class="grid gap-2">${accState.roles.map(r => `
      <label class="acc-rolecard ${d.role === r.key ? 'is-on' : ''} ${me || lastAdmin ? 'is-locked' : ''}">
        <input type="radio" name="acc-role" value="${esc(r.key)}" ${d.role === r.key ? 'checked' : ''} ${me || lastAdmin ? 'disabled' : ''}
          onchange="accState.pDraft.role=this.value; accRenderProfile()">
        <span class="min-w-0"><span class="font-semibold text-slate-900">${esc(r.name)}</span>${r.key === u.role ? ' <span class="text-xs text-slate-500">(current)</span>' : ''}
          <span class="block text-xs text-slate-500">${esc(r.description || '')}</span>
          <span class="block text-[11px] text-slate-500 mt-0.5">Scope: ${esc(ACC_SCOPE_LABEL[r.data_scope] || r.data_scope)} · ${r.key === 'SuperAdmin' ? 'full access' : `${Object.keys(r.perms || {}).length} modules`} · ${r.user_count} user${r.user_count === 1 ? '' : 's'}</span></span>
      </label>`).join('')}</div>
    ${(u.overrides || []).length && d.role !== u.role ? `<p class="acc-note">${u.overrides.length} individual permission${u.overrides.length === 1 ? '' : 's'} will stay in place on top of the new role. Use "Reset to role defaults" on the permissions tab to remove them.</p>` : ''}
    <div class="flex justify-end gap-2 pt-2 border-t border-slate-200">
      <button type="button" ${me || lastAdmin || d.role === u.role ? 'disabled' : ''} onclick="accSaveRole()" class="acc-btn is-primary">Change role</button>
    </div></div>`;
}
async function accSaveRole() {
  const u = accUser(accState.profile), d = accState.pDraft;
  if (d.role === u.role) return;
  const ok = await accDialog({ title: 'Change role?', ok: 'Change role',
    body: `<p class="text-sm text-slate-700"><b>${esc(u.full_name)}</b>: <b>${esc(accRoleName(u.role))}</b> → <b>${esc(accRoleName(d.role))}</b>.</p>
      <p class="text-sm text-slate-600">They will be signed out and get the new role's permissions when they sign in again.</p>` });
  if (!ok) return;
  if (!await accRpc('admin_update_user', { p_id: u.id, p_full_name: u.full_name, p_role: d.role, p_courses: u.assigned_courses, p_department: u.department || null })) return;
  accToast(`${u.full_name} is now ${accRoleName(d.role)}.`);
  await accReloadKeepProfile();
}

// --- module permissions for one user: inherited / individually granted / individually restricted ---
function accUserPermsHtml(u, me) {
  if (u.role === 'SuperAdmin') return '<p class="acc-note">Super Admins always have full access to every module. Individual permissions don\'t apply.</p>';
  const over = accState.pOver;
  const cats = accCategories();
  const locked = me;
  const changes = accPermChanges(u);
  return `<div class="space-y-3">
    <div class="flex flex-wrap gap-2 text-[11px]">
      <span class="acc-legend"><span class="acc-cell is-inh-on">✓</span> Inherited from role</span>
      <span class="acc-legend"><span class="acc-cell is-inh-off"></span> Not in role</span>
      <span class="acc-legend"><span class="acc-cell is-grant">＋</span> Individually granted</span>
      <span class="acc-legend"><span class="acc-cell is-restrict">✕</span> Individually restricted</span>
      <span class="acc-legend"><span class="acc-cell is-na">–</span> Not available</span>
    </div>
    <p class="text-xs text-slate-500">${locked ? 'You can\'t change your own permissions.' : `Click a box to override the <b>${esc(accRoleName(u.role))}</b> role for this person only; click again to go back to the role. Other ${esc(accRoleName(u.role))}s are not affected.`}</p>
    <div class="acc-matrix-wrap"><table class="acc-matrix">
      <thead><tr><th class="text-left">Module</th>${RBAC_ACTIONS.map(a => `<th>${RBAC_ACTION_LABELS[a]}</th>`).join('')}<th></th></tr></thead>
      ${cats.map(c => {
        const closed = accState.pCatsClosed.has(c.name);
        return `<tbody><tr class="acc-cat"><td colspan="${RBAC_ACTIONS.length + 2}"><button type="button" onclick="accToggleSet(accState.pCatsClosed, ${esc(JSON.stringify(c.name))}); accRenderProfile()" aria-expanded="${!closed}">
          <span class="acc-chev ${closed ? '' : 'is-open'}">›</span> ${esc(c.name)} <span class="text-slate-400 font-normal">(${c.mods.length})</span></button></td></tr>
        ${closed ? '' : c.mods.map(m => {
          const viewOn = accEffective(u, over, m.key, 'view');
          const rowOver = RBAC_ACTIONS.some(a => over.has(accPermKey(m.key, a)));
          return `<tr><td class="acc-mod"><div class="font-semibold text-slate-800">${esc(m.name)}</div><div class="text-[11px] text-slate-500">${esc(m.description || '')}</div></td>
          ${RBAC_ACTIONS.map(a => {
            if (!m.actions.includes(a)) return '<td><span class="acc-cell is-na" title="Not available for this module">–</span></td>';
            if (m.admin_only) return '<td><span class="acc-cell is-na" title="Super Admin only">🔒</span></td>';
            const k = accPermKey(m.key, a), base = accRoleHas(u.role, m.key, a), has = over.has(k);
            const val = has ? over.get(k) : base;
            const cls = has ? (val ? 'is-grant' : 'is-restrict') : (base ? 'is-inh-on' : 'is-inh-off');
            const label = has ? (val ? 'Individually granted' : 'Individually restricted') : base ? 'Inherited from role' : 'Not in role';
            const muted = a !== 'view' && val && !viewOn;
            return `<td><button type="button" class="acc-cell ${cls} ${muted ? 'is-muted' : ''}" ${locked ? 'disabled' : ''}
              title="${esc(m.name)} – ${RBAC_ACTION_LABELS[a]}: ${label}${muted ? ' (no effect without View)' : ''}"
              aria-label="${esc(m.name)} ${RBAC_ACTION_LABELS[a]}: ${label}" onclick="accCycle('${m.key}', '${a}')">${has ? (val ? '＋' : '✕') : base ? '✓' : ''}</button></td>`;
          }).join('')}
          <td>${rowOver && !locked ? `<button type="button" class="text-[11px] text-blue-800 hover:underline whitespace-nowrap" onclick="accInheritRow('${m.key}')">Use role</button>` : ''}</td></tr>`;
        }).join('')}</tbody>`;
      }).join('')}
    </table></div>
    ${locked ? '' : `<div class="acc-savebar">
      <span class="text-xs ${changes.length ? 'text-amber-800 font-semibold' : 'text-slate-500'}">${changes.length ? `${changes.length} unsaved change${changes.length === 1 ? '' : 's'}` : `${over.size} individual permission${over.size === 1 ? '' : 's'}`}</span>
      <span class="flex gap-2">
        <button type="button" class="acc-btn" ${over.size || (u.overrides || []).length ? '' : 'disabled'} onclick="accResetDefaults()">↺ Reset to role defaults</button>
        <button type="button" class="acc-btn is-primary" ${changes.length ? '' : 'disabled'} onclick="accSavePerms()">Save permissions</button>
      </span></div>`}
  </div>`;
}
function accToggleSet(set, v) { if (set.has(v)) set.delete(v); else set.add(v); }
function accCycle(m, a) {
  const u = accUser(accState.profile), k = accPermKey(m, a), over = accState.pOver;
  if (over.has(k)) over.delete(k);
  else {
    const base = accRoleHas(u.role, m, a);
    over.set(k, !base);
    // Granting an action needs View as well; restricting View hides the whole module.
    if (!base && a !== 'view' && !accEffective(u, over, m, 'view')) over.set(accPermKey(m, 'view'), true);
  }
  accRenderProfile();
}
function accInheritRow(m) { RBAC_ACTIONS.forEach(a => accState.pOver.delete(accPermKey(m, a))); accRenderProfile(); }
function accPermChanges(u) {
  const before = accOverMap(u), after = accState.pOver, out = [];
  const keys = new Set([...before.keys(), ...after.keys()]);
  keys.forEach(k => { if (before.get(k) !== after.get(k)) out.push({ k, from: before.get(k), to: after.get(k) }); });
  return out;
}
const accDescOver = v => (v === true ? 'granted' : v === false ? 'restricted' : 'role default');
function accChangeLines(changes) {
  return changes.map(c => {
    const [m, a] = c.k.split(':');
    const mod = accState.modules.find(x => x.key === m);
    return `<li><b>${esc(mod ? mod.name : m)} – ${RBAC_ACTION_LABELS[a]}</b>: ${accDescOver(c.from)} → ${accDescOver(c.to)}</li>`;
  }).join('');
}
async function accSavePerms() {
  const u = accUser(accState.profile), changes = accPermChanges(u);
  if (!changes.length) return;
  const ok = await accDialog({ title: `Save permissions for ${u.full_name}?`, ok: 'Save permissions',
    body: `<ul class="text-sm text-slate-700 list-disc pl-5 space-y-1 max-h-60 overflow-auto">${accChangeLines(changes)}</ul>
      <p class="text-xs text-slate-500">Only ${esc(u.full_name)} is affected. They get the change within two minutes, or at once after signing in again.</p>` });
  if (!ok) return;
  const payload = [...accState.pOver].map(([k, v]) => { const [module, action] = k.split(':'); return { module, action, allowed: v }; });
  if (!await accRpc('admin_set_user_overrides', { p_id: u.id, p_overrides: payload })) return;
  accToast('Permissions saved.');
  await accReloadKeepProfile();
}
async function accResetDefaults() {
  const u = accUser(accState.profile);
  const ok = await accDialog({ title: 'Reset to role defaults?', ok: 'Reset', danger: true,
    body: `<p class="text-sm text-slate-700">Remove all ${(u.overrides || []).length} individual permission(s) of <b>${esc(u.full_name)}</b>. They will have exactly the <b>${esc(accRoleName(u.role))}</b> role's permissions.</p>` });
  if (!ok) return;
  if (!await accRpc('admin_set_user_overrides', { p_id: u.id, p_overrides: [] })) return;
  accToast('Reset to role defaults.');
  await accReloadKeepProfile();
}

async function accResetPassword(id) {
  const u = accUser(id);
  const v = await accDialog({ title: `Reset password for ${u.full_name}`, ok: 'Reset password',
    body: `<label class="acc-lbl">New password<input name="pw" required minlength="8" class="acc-in font-mono" value="${accGenPassword()}"></label>
      <p class="text-xs text-slate-500">They will be signed out everywhere. Share the new password with them privately.</p>`,
    form: f => ((f.pw || '').length < 8 ? 'Password must be at least 8 characters.' : '') });
  if (!v) return;
  if (!await accRpc('admin_reset_password', { p_id: id, p_password: v.pw })) return;
  accToast(`Password reset for ${u.user_id}.`);
}
async function accToggleActive(id) {
  const u = accUser(id);
  const ok = await accDialog({ title: u.is_active ? `Deactivate ${u.full_name}?` : `Activate ${u.full_name}?`, ok: u.is_active ? 'Deactivate' : 'Activate', danger: u.is_active,
    body: `<p class="text-sm text-slate-700">${u.is_active ? 'They will be signed out at once and can\'t sign in until activated again. Their batches and history stay.' : 'They will be able to sign in again with their current password.'}</p>` });
  if (!ok) return;
  const { error } = await db.rpc('admin_set_user_active', { p_id: id, p_active: !u.is_active });
  if (error) return accToast(error.message, 'err');
  accToast(`${u.full_name} ${u.is_active ? 'deactivated' : 'activated'}.`);
  await accReloadKeepProfile();
}
async function accReloadKeepProfile() {
  const id = accState.profile, tab = accState.pTab;
  await accLoad();
  renderAccessPage();
  if (id) { accState.pTab = tab; accOpenProfile(id); }
  accState.audit = null;   // re-read the audit log next time
}

// =============== TAB 2: ROLES & PERMISSIONS ===============
function accRoleDirty() {
  const d = accState.roleDraft, r = d && accRole(d.key);
  if (!d || !r) return false;
  return d.name !== r.name || (d.description || '') !== (r.description || '') || d.scope !== r.data_scope || accPermsSig(d.perms) !== accPermsSig(r.perms || {});
}
const accPermsSig = p => Object.keys(p).sort().map(k => `${k}:${[...p[k]].sort().join(',')}`).filter(x => !x.endsWith(':')).join('|');
function accSelectRole(key) {
  if (accState.roleDraft && accState.roleDraft.key !== key && accRoleDirty() && !confirm('Discard the unsaved changes to this role?')) return;
  const r = accRole(key);
  if (!r) return;
  accState.roleSel = key;
  accState.roleDraft = { key, name: r.name, description: r.description || '', scope: r.data_scope,
    perms: Object.fromEntries(Object.entries(r.perms || {}).map(([k, v]) => [k, [...v]])) };
  accRenderBody();
}
function accRolesHtml() {
  if (!accState.roleSel || !accRole(accState.roleSel)) accState.roleSel = (accState.roles.find(r => r.key !== 'SuperAdmin') || accState.roles[0] || {}).key;
  if (!accState.roleDraft || accState.roleDraft.key !== accState.roleSel) {
    const r = accRole(accState.roleSel);
    if (r) accState.roleDraft = { key: r.key, name: r.name, description: r.description || '', scope: r.data_scope, perms: Object.fromEntries(Object.entries(r.perms || {}).map(([k, v]) => [k, [...v]])) };
  }
  return `<div class="grid grid-cols-1 lg:grid-cols-[260px_1fr] gap-4">
    <div class="acc-card p-3 space-y-2 self-start">
      <button type="button" onclick="accNewRole()" class="w-full px-3 py-2 rounded-lg bg-blue-900 hover:bg-blue-800 text-white text-sm font-semibold">＋ New role</button>
      ${accState.roles.map(r => `<button type="button" onclick="accSelectRole('${esc(r.key)}')" class="acc-rolepick ${accState.roleSel === r.key ? 'is-on' : ''}">
        <span class="flex items-center justify-between gap-2"><span class="font-semibold truncate">${esc(r.name)}</span>
          <span class="acc-count">${r.user_count}</span></span>
        <span class="block text-[11px] text-slate-500">${r.is_system ? 'System role · full access' : esc(ACC_SCOPE_LABEL[r.data_scope])}</span></button>`).join('')}
    </div>
    <div class="acc-card p-4">${accRoleEditorHtml()}</div></div>`;
}
function accRoleEditorHtml() {
  const d = accState.roleDraft, r = d && accRole(d.key);
  if (!r) return '<p class="text-sm text-slate-500">Choose a role.</p>';
  const sys = r.key === 'SuperAdmin';
  const cats = accCategories();
  const dirty = accRoleDirty();
  // "New": registered after the permission system was set up (not one of the first modules), in the last 14 days, and no role has it yet.
  const firstReg = Math.min(...accState.modules.map(m => new Date(m.registered_at).getTime()));
  const newMods = accState.modules.filter(m => !m.admin_only && new Date(m.registered_at).getTime() - firstReg > 3600e3 &&
    Date.now() - new Date(m.registered_at).getTime() < 14 * 864e5 && !accState.roles.some(x => x.key !== 'SuperAdmin' && (x.perms || {})[m.key])).map(m => m.key);
  const has = (m, a) => sys || (d.perms[m] || []).includes(a);
  const grantable = m => !sys && accGrantable(m);
  const colAll = (mods, a) => { const ms = mods.filter(m => grantable(m) && m.actions.includes(a)); return ms.length > 0 && ms.every(m => has(m.key, a)); };
  return `<div class="space-y-4">
    <div class="grid grid-cols-1 md:grid-cols-3 gap-3">
      <label class="acc-lbl">Role name<input class="acc-in" value="${esc(d.name)}" ${sys ? 'readonly' : ''} oninput="accState.roleDraft.name=this.value; accRoleBar()"></label>
      <label class="acc-lbl">Data scope<select class="acc-in bg-white" ${sys ? 'disabled' : ''} onchange="accState.roleDraft.scope=this.value; accRoleBar()">
        ${Object.entries(ACC_SCOPE_LABEL).map(([k, l]) => `<option value="${k}" ${d.scope === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <div class="acc-lbl">Users with this role<div class="mt-1 text-sm text-slate-800">${r.user_count} (${r.active_count} active)
        ${r.user_count ? `<button type="button" class="ml-1 text-xs text-blue-800 hover:underline" onclick="accState.tab='users'; accState.role='${esc(r.key)}'; renderAccessPage()">show</button>` : ''}</div></div>
      <label class="acc-lbl md:col-span-3">Description<input class="acc-in" value="${esc(d.description)}" placeholder="What this role is for" oninput="accState.roleDraft.description=this.value; accRoleBar()"></label>
    </div>
    <p class="text-xs text-slate-500"><b>Data scope</b> decides which batches the Create / Edit / Delete permissions apply to: every batch, or only the person's own batches plus their assigned courses. Viewing is not limited by scope.</p>
    ${sys ? '<p class="acc-note">The Super Admin role always has every permission on every module, including modules added later. It can\'t be edited, duplicated or deleted.</p>' : ''}
    ${newMods.length ? `<p class="acc-note is-new">New module${newMods.length === 1 ? '' : 's'} with no access yet: <b>${newMods.map(k => esc(accState.modules.find(m => m.key === k).name)).join(', ')}</b>. Nobody except Super Admins can use ${newMods.length === 1 ? 'it' : 'them'} until you grant access here.</p>` : ''}
    <div class="flex flex-wrap items-center gap-2 text-xs">
      <button type="button" class="acc-btn" onclick="accState.roleCatsClosed.clear(); accRenderBody()">Expand all</button>
      <button type="button" class="acc-btn" onclick="accCategories().forEach(c => accState.roleCatsClosed.add(c.name)); accRenderBody()">Collapse all</button>
      ${sys ? '' : `<span class="text-slate-400">|</span>
      <button type="button" class="acc-btn" onclick="accBulk('view', true)">Grant View on every module</button>
      <button type="button" class="acc-btn" onclick="accBulk('*', false)">Clear all</button>`}
    </div>
    <div class="acc-matrix-wrap"><table class="acc-matrix">
      <thead><tr><th class="text-left">Module</th>${RBAC_ACTIONS.map(a => `<th>${sys ? RBAC_ACTION_LABELS[a] : `<label class="inline-flex flex-col items-center gap-1 cursor-pointer" title="Grant or remove ${RBAC_ACTION_LABELS[a]} on every module">
        ${RBAC_ACTION_LABELS[a]}<input type="checkbox" ${colAll(accState.modules, a) ? 'checked' : ''} onchange="accBulk('${a}', this.checked)"></label>`}</th>`).join('')}<th>All</th></tr></thead>
      ${cats.map(c => {
        const closed = accState.roleCatsClosed.has(c.name);
        return `<tbody><tr class="acc-cat"><td><button type="button" onclick="accToggleSet(accState.roleCatsClosed, ${esc(JSON.stringify(c.name))}); accRenderBody()" aria-expanded="${!closed}">
          <span class="acc-chev ${closed ? '' : 'is-open'}">›</span> ${esc(c.name)} <span class="text-slate-400 font-normal">(${c.mods.length})</span></button></td>
          ${RBAC_ACTIONS.map(a => { const ms = c.mods.filter(m => grantable(m) && m.actions.includes(a));
            return `<td>${!sys && ms.length ? `<input type="checkbox" title="${RBAC_ACTION_LABELS[a]} for every ${esc(c.name)} module" ${colAll(c.mods, a) ? 'checked' : ''} onchange="accBulk('${a}', this.checked, ${esc(JSON.stringify(c.name))})">` : ''}</td>`; }).join('')}<td></td></tr>
        ${closed ? '' : c.mods.map(m => {
          const rowAll = m.actions.every(a => has(m.key, a));
          return `<tr><td class="acc-mod"><div class="font-semibold text-slate-800">${esc(m.name)}${newMods.includes(m.key) ? ' <span class="acc-pill is-new">New</span>' : ''}${m.admin_only ? ' <span class="acc-pill is-off">Super Admin only</span>' : ''}</div>
            <div class="text-[11px] text-slate-500">${esc(m.description || '')}</div></td>
            ${RBAC_ACTIONS.map(a => !m.actions.includes(a) ? '<td><span class="acc-cell is-na" title="Not available for this module">–</span></td>'
              : `<td><input type="checkbox" class="acc-check" aria-label="${esc(r.name)}: ${esc(m.name)} ${RBAC_ACTION_LABELS[a]}" ${has(m.key, a) || (m.admin_only && sys) ? 'checked' : ''} ${grantable(m) ? '' : 'disabled'}
                  onchange="accRoleSet('${m.key}', '${a}', this.checked)"></td>`).join('')}
            <td>${grantable(m) ? `<input type="checkbox" class="acc-check" aria-label="${esc(m.name)}: all actions" ${rowAll ? 'checked' : ''} onchange="accRoleRow('${m.key}', this.checked)">` : ''}</td></tr>`;
        }).join('')}</tbody>`;
      }).join('')}
    </table></div>
    <div class="acc-savebar" id="acc-role-bar">${accRoleBarHtml()}</div>
  </div>`;
}
function accRoleBarHtml() {
  const d = accState.roleDraft, r = accRole(d.key), dirty = accRoleDirty(), sys = r.key === 'SuperAdmin';
  return `<span class="text-xs ${dirty ? 'text-amber-800 font-semibold' : 'text-slate-500'}">${dirty ? 'Unsaved changes' : `Last changed ${esc(accWhen(r.updated_at))}`}</span>
    <span class="flex flex-wrap gap-2">
      ${sys ? '' : `<button type="button" class="acc-btn" onclick="accDuplicateRole()">⧉ Duplicate</button>
      <button type="button" class="acc-btn is-danger" ${r.user_count ? `disabled title="${r.user_count} user(s) still have this role"` : ''} onclick="accDeleteRole()">🗑 Delete</button>`}
      ${dirty ? '<button type="button" class="acc-btn" onclick="accState.roleDraft=null; accRenderBody()">Discard</button>' : ''}
      <button type="button" class="acc-btn is-primary" ${dirty ? '' : 'disabled'} onclick="accSaveRoleDraft()">Save role</button></span>`;
}
function accRoleBar() { const el = document.getElementById('acc-role-bar'); if (el) el.innerHTML = accRoleBarHtml(); }
function accRoleSet(m, a, on) {
  const p = accState.roleDraft.perms, mod = accState.modules.find(x => x.key === m);
  let acts = new Set(p[m] || []);
  if (on) { acts.add(a); acts.add('view'); } else if (a === 'view') acts = new Set(); else acts.delete(a);
  p[m] = mod.actions.filter(x => acts.has(x));
  if (!p[m].length) delete p[m];
  accRenderBody();
}
function accRoleRow(m, on) {
  const mod = accState.modules.find(x => x.key === m);
  if (on) accState.roleDraft.perms[m] = [...mod.actions]; else delete accState.roleDraft.perms[m];
  accRenderBody();
}
// Bulk: one action (or '*' = all) on every module, or only the modules of one category.
function accBulk(a, on, cat) {
  const p = accState.roleDraft.perms;
  accState.modules.filter(m => accGrantable(m) && (!cat || m.category === cat)).forEach(m => {
    let acts = new Set(p[m.key] || []);
    if (a === '*') acts = on ? new Set(m.actions) : new Set();
    else if (!m.actions.includes(a)) return;
    else if (on) { acts.add(a); acts.add('view'); }
    else if (a === 'view') acts = new Set();
    else acts.delete(a);
    p[m.key] = m.actions.filter(x => acts.has(x));
    if (!p[m.key].length) delete p[m.key];
  });
  accRenderBody();
}
function accRoleDiff(before, after) {
  const lines = [];
  accState.modules.forEach(m => {
    const b = new Set(before[m.key] || []), a = new Set(after[m.key] || []);
    const add = m.actions.filter(x => a.has(x) && !b.has(x)), rem = m.actions.filter(x => b.has(x) && !a.has(x));
    if (add.length || rem.length) lines.push(`<li><b>${esc(m.name)}</b>: ${add.length ? `<span class="text-emerald-700">+ ${add.map(x => RBAC_ACTION_LABELS[x]).join(', ')}</span>` : ''}${add.length && rem.length ? ' · ' : ''}${rem.length ? `<span class="text-red-700">− ${rem.map(x => RBAC_ACTION_LABELS[x]).join(', ')}</span>` : ''}</li>`);
  });
  return lines;
}
async function accSaveRoleDraft() {
  const d = accState.roleDraft, r = accRole(d.key);
  if (!d.name.trim()) return accToast('Please give the role a name.', 'err');
  const lines = accRoleDiff(r.perms || {}, d.perms);
  const other = [d.name !== r.name && `Name: ${esc(r.name)} → ${esc(d.name)}`, d.scope !== r.data_scope && `Data scope: ${esc(ACC_SCOPE_LABEL[r.data_scope])} → ${esc(ACC_SCOPE_LABEL[d.scope])}`,
    (d.description || '') !== (r.description || '') && 'Description updated'].filter(Boolean);
  const ok = await accDialog({ title: `Save "${d.name}"?`, ok: 'Save role',
    body: `<ul class="text-sm text-slate-700 list-disc pl-5 space-y-1 max-h-64 overflow-auto">${other.map(x => `<li>${x}</li>`).join('')}${lines.join('') || (other.length ? '' : '<li>No permission changes</li>')}</ul>
      <p class="text-xs text-slate-500">This applies to <b>${r.user_count}</b> user${r.user_count === 1 ? '' : 's'} with this role (individual exceptions stay in place). They get the change within two minutes.</p>` });
  if (!ok) return;
  if (!await accRpc('admin_save_role', { p_key: d.key, p_name: d.name.trim(), p_description: d.description, p_scope: d.scope, p_perms: d.perms })) return;
  accToast(`Role "${d.name.trim()}" saved.`);
  accState.roleDraft = null; accState.audit = null;
  await accLoad(); renderAccessPage();
}
async function accNewRole() {
  if (accState.roleDraft && accRoleDirty() && !confirm('Discard the unsaved changes to this role?')) return;
  const v = await accDialog({ title: 'New role', ok: 'Create role',
    body: `<label class="acc-lbl">Role name<input name="name" required maxlength="60" class="acc-in" placeholder="e.g. Academic Reviewer"></label>
      <label class="acc-lbl">Description<input name="desc" class="acc-in" placeholder="What this role is for"></label>
      <label class="acc-lbl">Data scope<select name="scope" class="acc-in bg-white">${Object.entries(ACC_SCOPE_LABEL).map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select></label>
      <label class="acc-lbl">Start with<select name="from" class="acc-in bg-white"><option value="">No permissions</option>
        ${accState.roles.filter(r => r.key !== 'SuperAdmin').map(r => `<option value="${esc(r.key)}">Same permissions as ${esc(r.name)}</option>`).join('')}</select></label>`,
    form: f => (!(f.name || '').trim() ? 'Please give the role a name.' : '') });
  if (!v) return;
  const perms = v.from ? (accRole(v.from).perms || {}) : {};
  const res = await accRpc('admin_save_role', { p_key: null, p_name: v.name.trim(), p_description: v.desc || '', p_scope: v.scope, p_perms: perms });
  if (!res) return;
  accToast(`Role "${v.name.trim()}" created${v.from ? '' : ' with no permissions yet'}.`);
  accState.roleSel = res.key; accState.roleDraft = null; accState.audit = null;
  await accLoad(); renderAccessPage();
}
async function accDuplicateRole() {
  const r = accRole(accState.roleDraft.key);
  const v = await accDialog({ title: `Duplicate "${r.name}"`, ok: 'Duplicate',
    body: `<label class="acc-lbl">Name of the copy<input name="name" required maxlength="60" class="acc-in" value="${esc(r.name)} (copy)"></label>
      <p class="text-xs text-slate-500">The copy gets the same permissions and data scope (as last saved). No users are moved.</p>`,
    form: f => (!(f.name || '').trim() ? 'Please give the role a name.' : '') });
  if (!v) return;
  const res = await accRpc('admin_duplicate_role', { p_from: r.key, p_name: v.name.trim() });
  if (!res) return;
  accToast(`Created "${v.name.trim()}".`);
  accState.roleSel = res.key; accState.roleDraft = null; accState.audit = null;
  await accLoad(); renderAccessPage();
}
async function accDeleteRole() {
  const r = accRole(accState.roleDraft.key);
  const ok = await accDialog({ title: `Delete role "${r.name}"?`, ok: 'Delete role', danger: true,
    body: '<p class="text-sm text-slate-700">The role and its permission settings are removed. This can\'t be undone (the audit log keeps a record).</p>' });
  if (!ok) return;
  if (!await accRpc('admin_delete_role', { p_key: r.key })) return;
  accToast(`Role "${r.name}" deleted.`);
  accState.roleSel = null; accState.roleDraft = null; accState.audit = null;
  await accLoad(); renderAccessPage();
}

// =============== TAB 3: ACCESS AUDIT LOG ===============
async function accLoadAudit() {
  accState.auditLoading = true;
  const { data, error } = await db.from('access_audit_log').select('*').order('at', { ascending: false }).limit(2000);
  accState.auditLoading = false;
  accState.audit = error ? [] : (data || []);
  if (error) accToast(error.message, 'err');
  if (accState.tab === 'audit') accRenderBody();
}
function accAuditRows() {
  const f = accState.auditF, q = f.q.trim().toLowerCase();
  return (accState.audit || []).filter(r => {
    const day = String(r.at).slice(0, 10);
    if (f.from && day < f.from) return false;
    if (f.to && day > f.to) return false;
    if (f.type && r.action_type !== f.type) return false;
    if (f.role && r.target_role !== f.role && !(r.target_type === 'role' && r.target_id === f.role)) return false;
    if (f.user && r.admin_user_id !== f.user && r.target_id !== f.user) return false;
    if (q && ![r.summary, r.admin_name, r.admin_user_id, r.target_name, r.target_id, r.action_type].join(' ').toLowerCase().includes(q)) return false;
    return true;
  });
}
function accAuditHtml() {
  if (!accState.audit) return '<div class="acc-card p-6 text-sm text-slate-500">Loading the audit log…</div>';
  const f = accState.auditF;
  const types = [...new Set(accState.audit.map(r => r.action_type))].sort();
  const rows = accAuditRows();
  const shown = rows.slice(0, accState.auditLimit);
  const inp = 'rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white';
  const set = (k) => `accState.auditF.${k}=this.value; accState.auditLimit=200; accRenderBody()`;
  return `<div class="acc-card">
    <div class="p-3 border-b border-slate-200 space-y-2">
      <p class="text-xs text-slate-500">Every change to users, roles and permissions, newest first. Entries are written by the database and can't be edited or deleted.</p>
      <div class="flex flex-wrap gap-2">
        <input type="search" value="${esc(f.q)}" placeholder="Search…" class="${inp} flex-1 min-w-[180px]" onchange="${set('q')}" aria-label="Search the audit log">
        <label class="text-xs text-slate-600 flex items-center gap-1">From <input type="date" value="${esc(f.from)}" class="${inp}" onchange="${set('from')}"></label>
        <label class="text-xs text-slate-600 flex items-center gap-1">To <input type="date" value="${esc(f.to)}" class="${inp}" onchange="${set('to')}"></label>
        <select class="${inp}" onchange="${set('type')}" aria-label="Action type"><option value="">All actions</option>${types.map(t => `<option ${f.type === t ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>
        <select class="${inp}" onchange="${set('role')}" aria-label="Role"><option value="">All roles</option>${accState.roles.map(r => `<option value="${esc(r.key)}" ${f.role === r.key ? 'selected' : ''}>${esc(r.name)}</option>`).join('')}</select>
        <select class="${inp}" onchange="${set('user')}" aria-label="User"><option value="">All users</option>${accState.users.map(u => `<option value="${esc(u.user_id)}" ${f.user === u.user_id ? 'selected' : ''}>${esc(u.full_name)}</option>`).join('')}</select>
        <button type="button" class="acc-btn" onclick="accState.auditF={q:'',from:'',to:'',role:'',user:'',type:''}; accRenderBody()">Clear</button>
        <button type="button" class="acc-btn" onclick="accAuditCsv()">⬇ CSV</button>
      </div>
    </div>
    ${rows.length ? `<div class="overflow-x-auto"><table class="w-full text-sm acc-table">
      <thead><tr><th>When</th><th>Changed by</th><th>Action</th><th>Affected</th><th>Summary</th></tr></thead>
      <tbody>${shown.map(r => {
        const open = accState.auditOpen.has(r.id);
        return `<tr class="acc-row" onclick="accToggleSet(accState.auditOpen, ${r.id}); accRenderBody()">
          <td class="text-xs whitespace-nowrap">${esc(accWhen(r.at))}</td>
          <td class="text-xs"><div class="font-semibold text-slate-800">${esc(r.admin_name || '')}</div><div class="font-mono text-[11px] text-slate-500">${esc(r.admin_user_id || '')}</div></td>
          <td><span class="acc-pill ${/restrict|deactivat|deleted|reset/i.test(r.action_type) ? 'is-warn' : /grant|creat|registered|activat/i.test(r.action_type) ? 'is-ok' : 'is-ex'}">${esc(r.action_type)}</span></td>
          <td class="text-xs"><span class="text-slate-500">${r.target_type === 'role' ? 'Role' : r.target_type === 'module' ? 'Module' : 'User'}:</span> <b>${esc(r.target_name || r.target_id || '')}</b>
            ${r.target_type === 'user' && r.target_id ? `<div class="font-mono text-[11px] text-slate-500">${esc(r.target_id)}${r.target_role ? ' · ' + esc(accRoleName(r.target_role)) : ''}</div>` : ''}</td>
          <td class="text-xs text-slate-700">${esc(r.summary || '')} <span class="text-blue-800">${r.before || r.after ? (open ? '▾' : '▸ details') : ''}</span></td></tr>
          ${open && (r.before || r.after) ? `<tr><td colspan="5" class="bg-slate-50">${accAuditDetail(r)}</td></tr>` : ''}`;
      }).join('')}</tbody></table></div>
      ${rows.length > shown.length ? `<div class="p-3 text-center"><button type="button" class="acc-btn" onclick="accState.auditLimit+=200; accRenderBody()">Show more (${rows.length - shown.length} left)</button></div>` : ''}`
      : '<p class="p-6 text-center text-sm text-slate-500">No entries match these filters.</p>'}
  </div>`;
}
function accAuditDetail(r) {
  const b = r.before || {}, a = r.after || {};
  const perms = x => (x && typeof x === 'object' && !Array.isArray(x) && x.perms) ? x.perms : null;
  const parts = [];
  if (perms(b) || perms(a)) {
    const lines = accRoleDiff(perms(b) || {}, perms(a) || {});
    if (lines.length) parts.push(`<p class="font-semibold text-xs text-slate-700">Permissions</p><ul class="text-xs list-disc pl-5">${lines.join('')}</ul>`);
  }
  if (Array.isArray(b) || Array.isArray(a)) {   // individual permissions (lists)
    const fmt = list => (list || []).map(o => `${(accState.modules.find(m => m.key === o.module) || {}).name || o.module} – ${RBAC_ACTION_LABELS[o.action] || o.action}: ${o.allowed ? 'granted' : 'restricted'}`);
    parts.push(`<div class="grid sm:grid-cols-2 gap-3 text-xs"><div><p class="font-semibold text-slate-700">Previous</p>${fmt(b).map(x => `<div>${esc(x)}</div>`).join('') || '<div class="text-slate-500">Role defaults only</div>'}</div>
      <div><p class="font-semibold text-slate-700">Updated</p>${fmt(a).map(x => `<div>${esc(x)}</div>`).join('') || '<div class="text-slate-500">Role defaults only</div>'}</div></div>`);
  } else {
    const keys = [...new Set([...Object.keys(b), ...Object.keys(a)])].filter(k => k !== 'perms');
    const show = v => (v === null || v === undefined || v === '' ? '—' : Array.isArray(v) ? (v.join(', ') || '—') : k_role(v));
    const k_role = v => String(ROLE_NAMES[v] || v);
    if (keys.length) parts.push(`<table class="text-xs"><tr><th class="text-left pr-4 text-slate-500">Field</th><th class="text-left pr-4 text-slate-500">Previous</th><th class="text-left text-slate-500">Updated</th></tr>
      ${keys.map(k => `<tr><td class="pr-4 font-semibold">${esc(k)}</td><td class="pr-4">${esc(show(b[k]))}</td><td>${esc(show(a[k]))}</td></tr>`).join('')}</table>`);
  }
  return `<div class="p-2 space-y-2">${parts.join('') || '<span class="text-xs text-slate-500">No details.</span>'}</div>`;
}
function accAuditCsv() {
  const rows = accAuditRows();
  downloadCsv(`access-audit-log_${localDateStr()}.csv`, [['When', 'Changed by', 'Changed by ID', 'Action', 'Target type', 'Target', 'Target ID', 'Role', 'Summary', 'Previous', 'Updated'],
    ...rows.map(r => [accWhen(r.at), r.admin_name, r.admin_user_id, r.action_type, r.target_type, r.target_name, r.target_id, accRoleName(r.target_role),
      r.summary, r.before ? JSON.stringify(r.before) : '', r.after ? JSON.stringify(r.after) : ''])]);
}
