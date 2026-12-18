// ---------------------------------------------------------------------------
// Desktop left sidebar (screens 768px and wider). Phones keep the top header,
// bottom bar and "More" menu (mobile.js).
//  - Dashboard is a single item; the other pages sit in four groups
//    (Course Management, Mentor Hub, Team Management, Reports & Key Details, MIS & Budget, Admin) that open like an accordion:
//    one group at a time, click again to close, 280 ms slide.
//  - Groups always start closed and their open/closed state is never saved.
//  - The sidebar starts collapsed (icons only). Expanding or collapsing it is
//    remembered on this device. Collapsed: hover shows a tooltip, clicking a
//    group icon opens its pages in a small pop-out menu.
// ---------------------------------------------------------------------------

const SB_STATE_KEY = 'sm_sidebar_state';   // 'collapsed' | 'expanded' (default: collapsed)

const SB_TITLES = {
  my: ['Course Calendar', 'Dashboard'], todo: ['Course Calendar', 'My To-Do'], batches: ['Course Management', 'Course Batches'], today: ['Course Management', "Today's Live Classes"],
  calendar: ['Course Management', 'Calendar'], access: ['Admin', 'User & Access Management'], mentordir: ['Mentor Hub', 'Mentor Directory'], teamdir: ['Team Management', 'Team Directory'], tasks: ['Team Management', 'Task Assignments'], mentors: ['Mentor Hub', 'Mentor Directory'],
  report: ['Mentor Hub', 'Mentor Assignment Report'], streams: ['Reports & Key Details', 'Owners & Key Dates'],
  mgmt: ['Reports & Key Details', 'Management Reports'], activity: ['Admin', 'Activity Log'], sent: ['Course Management', 'Schedule Sent'], approvals: ['Course Management', 'Change Approvals']
};

function sbGo(tab) {
  if (typeof closeSearch === 'function' && typeof srch !== 'undefined' && srch.open) closeSearch();
  sbCloseFly();
  const home = document.getElementById('view-home');
  if (home.classList.contains('hidden')) showView('view-home');
  switchHomeTab(tab);
  window.scrollTo({ top: 0 });
}

function sbMark(tab, crumb, title) {
  if (tab === 'mentors') tab = 'mentordir';   // Mentor Occupancy merged into Mentor Directory
  document.querySelectorAll('#sidebar [data-sbtab]').forEach(b => {
    const on = b.dataset.sbtab === tab;
    b.classList.toggle('is-active', on);
    if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  });
  // A group whose page is open gets a small marker on its header (visible while the group is closed).
  document.querySelectorAll('#sidebar .sb-group').forEach(g => g.classList.toggle('has-active', !!g.querySelector('.sb-item.is-active')));
  const t = SB_TITLES[tab] || [crumb || 'Course Calendar', title || ''];
  document.getElementById('sb-crumb').textContent = crumb || t[0];
  document.getElementById('sb-title').textContent = title || t[1];
}

// ---- accordion ----
function sbSetGroup(id, open) {
  const g = document.querySelector(`#sidebar .sb-group[data-group="${id}"]`);
  if (!g) return;
  g.classList.toggle('is-open', open);
  g.querySelector('.sb-ghead').setAttribute('aria-expanded', open ? 'true' : 'false');
  g.querySelectorAll('.sb-gbody button').forEach(b => { b.tabIndex = open ? 0 : -1; });
}

function sbToggleGroup(id) {
  if (document.body.classList.contains('sb-collapsed')) return sbOpenFly(id);
  const g = document.querySelector(`#sidebar .sb-group[data-group="${id}"]`);
  const opening = g && !g.classList.contains('is-open');
  document.querySelectorAll('#sidebar .sb-group').forEach(x => sbSetGroup(x.dataset.group, false));
  if (opening) sbSetGroup(id, true);
}

function sbCloseAllGroups() {
  document.querySelectorAll('#sidebar .sb-group').forEach(x => sbSetGroup(x.dataset.group, false));
}

// ---- collapsed mode: pop-out menu for a group ----
function sbFlyEl() {
  let f = document.getElementById('sb-fly');
  if (!f) {
    f = document.createElement('div');
    f.id = 'sb-fly';
    f.className = 'sb-fly';
    f.setAttribute('role', 'menu');
    f.hidden = true;
    document.body.appendChild(f);
  }
  return f;
}

function sbOpenFly(id) {
  const g = document.querySelector(`#sidebar .sb-group[data-group="${id}"]`);
  const fly = sbFlyEl();
  if (!g) return;
  if (!fly.hidden && fly.dataset.group === id) return sbCloseFly();
  const head = g.querySelector('.sb-ghead');
  const items = [...g.querySelectorAll('.sb-gbody .sb-item')].filter(b => !b.classList.contains('hidden'));
  fly.innerHTML = `<p class="sb-fly-title">${esc(head.dataset.tip || '')}</p>`;
  items.forEach(src => {
    const b = src.cloneNode(true);
    b.removeAttribute('id');
    b.removeAttribute('data-tip');
    b.tabIndex = 0;
    b.setAttribute('role', 'menuitem');
    b.classList.remove('sb-sub');
    b.addEventListener('click', () => sbCloseFly());
    fly.appendChild(b);
  });
  const r = head.getBoundingClientRect();
  fly.dataset.group = id;
  fly.hidden = false;
  fly.style.left = `${Math.round(r.right + 10)}px`;
  fly.style.top = `${Math.round(Math.min(r.top - 6, window.innerHeight - fly.offsetHeight - 10))}px`;
  head.setAttribute('aria-expanded', 'true');
  sbHideTip();
  const first = fly.querySelector('.sb-item');
  if (first) first.focus({ preventScroll: true });
}

function sbCloseFly() {
  const fly = document.getElementById('sb-fly');
  if (!fly || fly.hidden) return;
  const head = document.querySelector(`#sidebar .sb-group[data-group="${fly.dataset.group}"] .sb-ghead`);
  if (head && document.body.classList.contains('sb-collapsed')) head.setAttribute('aria-expanded', 'false');
  fly.hidden = true;
  fly.dataset.group = '';
}

// ---- collapsed mode: tooltips (the sidebar clips overflow, so the tip lives on <body>) ----
function sbTipEl() {
  let t = document.getElementById('sb-tip');
  if (!t) {
    t = document.createElement('div');
    t.id = 'sb-tip';
    t.className = 'sb-tip';
    t.setAttribute('role', 'tooltip');
    t.hidden = true;
    document.body.appendChild(t);
  }
  return t;
}
function sbShowTip(el) {
  if (!document.body.classList.contains('sb-collapsed') || !el.dataset.tip) return;
  const fly = document.getElementById('sb-fly');
  if (fly && !fly.hidden) return;
  const t = sbTipEl();
  t.textContent = el.dataset.tip;
  t.hidden = false;
  const r = el.getBoundingClientRect();
  t.style.left = `${Math.round(r.right + 10)}px`;
  t.style.top = `${Math.round(r.top + r.height / 2 - t.offsetHeight / 2)}px`;
}
function sbHideTip() { const t = document.getElementById('sb-tip'); if (t) t.hidden = true; }

function sbApplyCollapsed(c) {
  document.body.classList.toggle('sb-collapsed', c);
  const btn = document.querySelector('#sidebar .sb-collapse');
  if (btn) {
    btn.setAttribute('aria-label', c ? 'Expand sidebar' : 'Collapse sidebar');
    btn.setAttribute('aria-expanded', c ? 'false' : 'true');
  }
  sbCloseFly();
  sbHideTip();
  // Groups never carry over between modes: start closed either way.
  sbCloseAllGroups();
}

// Role-based links, user card; called when the app opens.
function sbInit() {
  if (!currentUser) return;
  applyAccessUI();   // pages and groups follow the user's permissions (rbac.js)
  document.getElementById('sb-user-name').textContent = currentUser.full_name || currentUser.user_id;
  document.getElementById('sb-user-role').textContent = `${currentUser.user_id} · ${roleLabel(currentUser.role)}`;
  document.getElementById('sb-avatar').textContent = String(currentUser.full_name || '?').trim().split(/\s+/).slice(0, 2).map(w => w[0]).join('').toUpperCase();
  let saved = null;
  try { saved = localStorage.getItem(SB_STATE_KEY); } catch (_) {}
  sbApplyCollapsed(saved !== 'expanded');   // collapsed unless the user expanded it before
  document.body.classList.add('has-sidebar');
}

function sbToggleCollapse() {
  const c = !document.body.classList.contains('sb-collapsed');
  sbApplyCollapsed(c);
  try { localStorage.setItem(SB_STATE_KEY, c ? 'collapsed' : 'expanded'); } catch (_) {}
  // Charts and the calendar size themselves to the page width; redraw the open tab.
  if (typeof renderExtraTab === 'function' && typeof activeHomeTab !== 'undefined') setTimeout(() => renderExtraTab(activeHomeTab), 300);
}

(function sbWireEvents() {
  const side = () => document.getElementById('sidebar');
  document.addEventListener('mouseover', e => {
    const el = e.target.closest && e.target.closest('#sidebar [data-tip]');
    if (el) sbShowTip(el); else if (!e.target.closest || !e.target.closest('#sb-tip')) sbHideTip();
  });
  document.addEventListener('focusin', e => {
    const el = e.target.closest && e.target.closest('#sidebar [data-tip]');
    if (el && el.matches(':focus-visible')) sbShowTip(el); else sbHideTip();
  });
  document.addEventListener('click', e => {
    const fly = document.getElementById('sb-fly');
    if (fly && !fly.hidden && !fly.contains(e.target) && !e.target.closest('#sidebar .sb-ghead')) sbCloseFly();
  });
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    const fly = document.getElementById('sb-fly');
    if (fly && !fly.hidden) {
      const head = document.querySelector(`#sidebar .sb-group[data-group="${fly.dataset.group}"] .sb-ghead`);
      sbCloseFly();
      if (head) head.focus();
    }
    sbHideTip();
  });
  window.addEventListener('resize', () => { sbCloseFly(); sbHideTip(); });
  document.addEventListener('scroll', e => { if (side() && side().contains(e.target)) { sbCloseFly(); sbHideTip(); } }, true);
})();

// Keep the sidebar in step with tab and page changes.
(function wrapForSidebar() {
  const sw = window.switchHomeTab;
  if (typeof sw === 'function') window.switchHomeTab = function (tab) { sw(tab); sbMark(tab); };
  const sv = window.showView;
  if (typeof sv === 'function') window.showView = function (id) {
    sv(id);
    if (id === 'view-home') sbMark(typeof activeHomeTab !== 'undefined' ? activeHomeTab : 'my');
    else if (id === 'view-new-batch') sbMark('', 'Course Batches', 'Create New Batch');
    else if (id === 'view-batch-workspace') sbMark('batches', 'Course Batches', 'Batch schedule');
  };
  const ea = window.enterApp;
  if (typeof ea === 'function') window.enterApp = function () { sbInit(); return ea.apply(this, arguments); };   // return it, so later steps (router.js) can wait for sign-in to finish
})();
