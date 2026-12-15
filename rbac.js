// StudyMEDIC Course Calendar — role-based access control (front end)
//
// * registerModule(): every module of the app registers itself here (key, name, category, actions, the pages it owns).
//   When a Super Admin signs in, the registry is sent to the database (admin_sync_modules). A module the database has
//   not seen before is added with NO access for any role (default deny) until a Super Admin grants it in
//   Manage Users → Roles & Permissions.
// * can(module, action): what the signed-in user may do. It reads the user's effective permissions from the database
//   (app_my_access: role permissions + individual grants / restrictions). The database enforces the same rules.
// Loaded before every other script so that each file can call registerModule() at the top.

const RBAC_ACTIONS = ['view', 'create', 'edit', 'delete', 'export', 'approve'];
const RBAC_ACTION_LABELS = { view: 'View', create: 'Create', edit: 'Edit', delete: 'Delete', export: 'Export', approve: 'Approve' };
const APP_MODULES = new Map();
let ROLE_NAMES = { SuperAdmin: 'Super Admin', TeamLead: 'Team Lead', DocumentController: 'Document Controller' };

function registerModule(def) {
  if (!def || !def.key) return;
  const actions = ['view', ...(def.actions || []).filter(a => a !== 'view' && RBAC_ACTIONS.includes(a))];
  APP_MODULES.set(def.key, {
    key: def.key, name: def.name || def.key, category: def.category || 'General', description: def.description || '',
    actions, sort: def.sort ?? 100, admin_only: !!def.adminOnly, tabs: def.tabs || []
  });
}

const isSuperAdmin = () => !!currentUser && currentUser.role === 'SuperAdmin';
function can(mod, act = 'view') {
  if (!currentUser) return false;
  if (isSuperAdmin()) return true;
  const a = currentUser.perms && currentUser.perms[mod];
  return Array.isArray(a) && a.includes(act) && (act === 'view' || a.includes('view'));
}
// 'all' = every batch; 'assigned' = own batches + assigned courses (for editing).
const scopeAll = () => isSuperAdmin() || (!!currentUser && currentUser.scope === 'all');

// Pages (home tabs) and the modules that own them.
function tabModules(tab) { return [...APP_MODULES.values()].filter(m => m.tabs.includes(tab)).map(m => m.key); }
function canOpenTab(tab) {
  const mods = tabModules(tab);
  return mods.length === 0 ? isSuperAdmin() : mods.some(k => can(k, 'view'));
}

async function loadMyAccess() {
  if (!currentUser || !db) return false;
  const { data, error } = await db.rpc('app_my_access');
  if (error || !data) return false;
  const before = JSON.stringify([currentUser.role, currentUser.scope, currentUser.perms]);
  Object.assign(currentUser, { role: data.role, role_name: data.role_name, scope: data.scope, perms: data.perms || {} });
  try { localStorage.setItem('sm_current_user', JSON.stringify(currentUser)); } catch (_) {}
  return before !== JSON.stringify([currentUser.role, currentUser.scope, currentUser.perms]);
}

async function loadRoleNames() {
  const { data } = await db.from('app_roles').select('key, name');
  if (Array.isArray(data)) data.forEach(r => { ROLE_NAMES[r.key] = r.name; });
}

async function syncModuleRegistry() {
  if (!isSuperAdmin()) return null;
  const payload = [...APP_MODULES.values()].map(({ tabs, ...m }) => m);
  const { data, error } = await db.rpc('admin_sync_modules', { p_modules: payload });
  return error ? null : data;
}

// Show / hide navigation and buttons by permission. Safe to call again after permissions change.
function applyAccessUI() {
  if (!currentUser) return;
  const show = (id, on) => { const el = document.getElementById(id); if (el) el.classList.toggle('hidden', !on); };
  // Desktop tab strip (fallback navigation) and sidebar items follow the page permissions.
  (typeof HOME_TABS !== 'undefined' ? HOME_TABS : []).forEach(t => {
    show(`tab-btn-${t}`, canOpenTab(t));
    document.querySelectorAll(`#sidebar [data-sbtab="${t}"]`).forEach(b => b.classList.toggle('hidden', !canOpenTab(t)));
  });
  // A sidebar group with nothing visible in it is hidden too.
  document.querySelectorAll('#sidebar .sb-group').forEach(g => {
    const any = [...g.querySelectorAll('.sb-gbody .sb-item')].some(b => !b.classList.contains('hidden'));
    g.classList.toggle('hidden', !any);
  });
  show('btn-admin-mentors', can('mentors', 'create'));
  show('btn-tab-add-mentor', can('mentors', 'create'));
  document.body.classList.toggle('no-create-batch', !can('batches', 'create'));
  if (typeof mobileApplyAccess === 'function') mobileApplyAccess();
}

// Called by switchHomeTab: a page the user may not open shows a short notice instead.
function accessDeniedHtml(tab) {
  const names = tabModules(tab).map(k => APP_MODULES.get(k)?.name).filter(Boolean).join(' / ') || 'this page';
  return `<div class="bg-white rounded-xl border border-slate-200 p-8 text-center">
    <div class="text-3xl mb-2" aria-hidden="true">🔒</div>
    <p class="font-semibold text-slate-800">You don't have access to ${esc(names)}.</p>
    <p class="text-sm text-slate-500 mt-1">Ask a Super Admin if you need it.</p></div>`;
}

// Re-check permissions now and then, so changes made by a Super Admin reach open sessions without a reload.
let __accessTimer = null;
function startAccessWatch() {
  clearInterval(__accessTimer);
  __accessTimer = setInterval(async () => {
    if (document.hidden || !currentUser) return;
    const changed = await loadMyAccess();
    if (changed) {
      applyAccessUI();
      if (typeof activeHomeTab !== 'undefined' && !canOpenTab(activeHomeTab)) switchHomeTab('my');
      else if (typeof renderExtraTab === 'function' && typeof activeHomeTab !== 'undefined') switchHomeTab(activeHomeTab);
    }
  }, 120000);
}
