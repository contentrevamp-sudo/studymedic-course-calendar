// ---------------------------------------------------------------------------
// Desktop left sidebar (screens 768px and wider). Phones keep the top header,
// bottom bar and "More" menu (mobile.js).
//  - one link per home tab, plus Add Mentor / Manage Users for the right roles
//  - shows which page is open, and the page title in the top bar
//  - can be collapsed to icons only; the choice is remembered on this device
// ---------------------------------------------------------------------------

const SB_TITLES = {
  my: ['Workspace', 'My Dashboard'], batches: ['Workspace', 'Course Batches'], today: ['Workspace', "Today's Live Classes"],
  calendar: ['Workspace', 'Calendar'], mentors: ['Mentors', 'Mentor Occupancy & Availability'],
  report: ['Mentors', 'Mentor Assignment Report'], streams: ['Planning', 'Streams, Owners & Key Dates'],
  mgmt: ['Planning', 'Management Reports'], activity: ['Admin', 'Activity Log']
};

function sbGo(tab) {
  if (typeof closeSearch === 'function' && typeof srch !== 'undefined' && srch.open) closeSearch();
  const home = document.getElementById('view-home');
  if (home.classList.contains('hidden')) showView('view-home');
  switchHomeTab(tab);
  window.scrollTo({ top: 0 });
}

function sbMark(tab, crumb, title) {
  document.querySelectorAll('#sidebar [data-sbtab]').forEach(b => {
    const on = b.dataset.sbtab === tab;
    b.classList.toggle('is-active', on);
    if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  });
  const t = SB_TITLES[tab] || [crumb || 'Course Calendar', title || ''];
  document.getElementById('sb-crumb').textContent = crumb || t[0];
  document.getElementById('sb-title').textContent = title || t[1];
}

// Role-based links, user card; called when the app opens.
function sbInit() {
  if (!currentUser) return;
  const mgr = ['SuperAdmin', 'TeamLead', 'Manager'].includes(currentUser.role), admin = currentUser.role === 'SuperAdmin';
  document.getElementById('sb-mgmt').classList.toggle('hidden', !mgr);
  document.getElementById('sb-activity').classList.toggle('hidden', !admin);
  document.getElementById('sb-admin-sec').classList.toggle('hidden', !admin);
  document.getElementById('sb-user-name').textContent = currentUser.full_name || currentUser.user_id;
  document.getElementById('sb-user-role').textContent = `${currentUser.user_id} · ${currentUser.role === 'TeamLead' ? 'Team Lead' : currentUser.role}`;
  document.getElementById('sb-avatar').textContent = String(currentUser.full_name || '?').trim().split(/\s+/).slice(0, 2).map(w => w[0]).join('').toUpperCase();
  let collapsed = false;
  try { collapsed = localStorage.getItem('sm_sidebar') === 'collapsed'; } catch (_) {}
  document.body.classList.toggle('sb-collapsed', collapsed);
  document.body.classList.add('has-sidebar');
}

function sbToggleCollapse() {
  const c = !document.body.classList.contains('sb-collapsed');
  document.body.classList.toggle('sb-collapsed', c);
  try { localStorage.setItem('sm_sidebar', c ? 'collapsed' : 'open'); } catch (_) {}
  // Charts and the calendar size themselves to the page width; redraw the open tab.
  if (typeof renderExtraTab === 'function' && typeof activeHomeTab !== 'undefined') setTimeout(() => renderExtraTab(activeHomeTab), 220);
}

// Keep the sidebar in step with tab and page changes.
(function wrapForSidebar() {
  const sw = window.switchHomeTab;
  if (typeof sw === 'function') window.switchHomeTab = function (tab) { sw(tab); sbMark(tab); };
  const sv = window.showView;
  if (typeof sv === 'function') window.showView = function (id) {
    sv(id);
    if (id === 'view-home') sbMark(typeof activeHomeTab !== 'undefined' ? activeHomeTab : 'batches');
    else if (id === 'view-new-batch') sbMark('', 'Course Batches', 'Create New Batch');
    else if (id === 'view-batch-workspace') sbMark('batches', 'Course Batches', 'Batch schedule');
  };
  const ea = window.enterApp;
  if (typeof ea === 'function') window.enterApp = function () { sbInit(); ea(); };
})();
