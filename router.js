// ==================== # ROUTING (17 Dec 2026) ====================
// Every page has its own address after the #, so it can be bookmarked or shared, Refresh stays on it,
// and the browser's Back / Forward buttons move between pages:
//   #/dashboard, #/course-batches, #/change-approvals, #/schedule-sent, #/my-todo, #/manage-users …
//   #/batch/SM-MRCOG-P2-2701-01            a batch's page (old IDs like SM-B-1115 still work)
//   #/batch/SM-MRCOG-P2-2701-01/session/<id>  …and scroll to one session
//   #/new-batch                             Create New Batch
// Opening an address still goes through the same permission checks as the menu.
// With no # in the address, the app starts on the Dashboard as before.

const RT_SLUGS = {
  my: 'dashboard', todo: 'my-todo', batches: 'course-batches', today: 'todays-live-classes', calendar: 'calendar',
  sent: 'schedule-sent', approvals: 'change-approvals', mentors: 'mentor-occupancy', report: 'mentor-assignment-report',
  mentordir: 'mentor-directory', teamdir: 'team-directory', tasks: 'task-assignments', streams: 'owners-key-dates',
  mgmt: 'management-reports', activity: 'activity-log', access: 'manage-users', subs: 'subscriptions-and-renewals'
};
const rtSlugify = t => String(t || '').toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
function rtSlug(tab) {
  if (RT_SLUGS[tab]) return RT_SLUGS[tab];
  const p = typeof PLANNED_PAGES !== 'undefined' && PLANNED_PAGES[tab];
  return p ? rtSlugify(p.title) : tab;
}
function rtTabFromSlug(slug) {
  slug = decodeURIComponent(slug || '').toLowerCase();
  return HOME_TABS.find(t => rtSlug(t) === slug) || HOME_TABS.find(t => t === slug) || null;
}
const rtVisible = id => !document.getElementById(id).classList.contains('hidden');

const RT_START_HASH = location.hash;   // the address the app was opened with (a bookmark, a shared link, a refresh)
let rtSilent = 0, rtOpening = null, rtTimer = null, rtReady = false;

// The address for what is on screen now.
function rtCurrent() {
  if (rtVisible('view-batch-workspace') && typeof activeBatch !== 'undefined' && activeBatch) {
    return `#/batch/${encodeURIComponent(activeBatch.batch_code || activeBatch.id)}`;
  }
  if (rtVisible('view-new-batch')) return '#/new-batch';
  return `#/${rtSlug(activeHomeTab)}`;
}
function rtTitle() {
  if (rtVisible('view-batch-workspace') && typeof activeBatch !== 'undefined' && activeBatch) return `${activeBatch.batch_code || ''} ${activeBatch.batch_name || ''}`.trim();
  if (rtVisible('view-new-batch')) return 'Create New Batch';
  return ((typeof SB_TITLES !== 'undefined' && SB_TITLES[activeHomeTab]) || [])[1] || 'Dashboard';
}
// Put the current page in the address bar (one history entry per page change).
function rtSync(replace) {
  if (!rtReady || rtSilent || rtOpening) return;
  const h = rtCurrent();
  if (location.hash !== h) history[replace ? 'replaceState' : 'pushState'](null, '', h);
  document.title = `${rtTitle()} · StudyMEDIC Course Calendar`;
}
function rtQueue() { clearTimeout(rtTimer); rtTimer = setTimeout(() => rtSync(false), 0); }

// Open the page an address points to.
async function rtApply(hash) {
  const parts = String(hash || '').replace(/^#\/?/, '').split('/').filter(Boolean);
  if (!parts.length) return;
  rtSilent++;
  try {
    if (parts[0] === 'batch' && parts[1]) {
      const key = decodeURIComponent(parts[1]);
      let b = (allBatchesCache || []).find(x => x.batch_code === key || x.legacy_code === key || x.id === key);
      if (!b) {
        const { data } = await db.from('batches').select('id, batch_code, legacy_code')
          .or(`batch_code.eq.${key},legacy_code.eq.${key}`).limit(1);
        b = (data || [])[0];
      }
      if (!b) { rtNotFound(`Batch ${key} was not found. It may have been deleted, or its Batch ID changed.`); return; }
      if (parts[2] === 'session' && parts[3] && typeof srchOpenSession === 'function') await srchOpenSession(b.id, decodeURIComponent(parts[3]));
      else await openBatchWorkspace(b.id);
    } else if (parts[0] === 'new-batch') {
      if (can('batches', 'create') && typeof openNewBatchView === 'function') await openNewBatchView();
      else rtNotFound('You don\u2019t have permission to create batches.');
    } else {
      const tab = rtTabFromSlug(parts[0]);
      if (!tab) { rtNotFound(`There is no page called "${decodeURIComponent(parts[0])}".`); return; }
      if (!rtVisible('view-home')) showView('view-home');
      switchHomeTab(tab);
      window.scrollTo({ top: 0 });
    }
  } finally {
    rtSilent--;
    rtSync(true);   // tidy the address (e.g. an old batch ID becomes the new one)
  }
}
function rtNotFound(msg) {
  if (!rtVisible('view-home')) showView('view-home');
  switchHomeTab(activeHomeTab || 'my');
  if (typeof chToast === 'function') chToast(msg); else alert(msg);
}

// ---- hook into the app's own navigation ----
(function rtWire() {
  const origTab = switchHomeTab;
  window.switchHomeTab = function (tab) { const r = origTab.apply(this, arguments); if (rtVisible('view-home')) rtQueue(); return r; };
  const origView = showView;
  window.showView = function (id) { const r = origView.apply(this, arguments); if (id !== 'view-batch-workspace') rtQueue(); return r; };
  const origOpen = openBatchWorkspace;
  window.openBatchWorkspace = async function (batchId) {
    rtOpening = batchId;
    try { return await origOpen.apply(this, arguments); }
    finally { rtOpening = null; rtQueue(); }
  };
  // After sign-in the app starts on the Dashboard; then open the page the address asked for.
  const origEnter = enterApp;
  window.enterApp = async function () {
    const r = await origEnter.apply(this, arguments);
    rtReady = true;
    const start = RT_START_HASH && RT_START_HASH !== '#/' && RT_START_HASH !== '#/dashboard' ? RT_START_HASH : '';
    if (start) {
      // Batch pages need the batch list first.
      for (let i = 0; i < 40 && !(allBatchesCache || []).length && /^#\/batch\//.test(start); i++) await new Promise(res => setTimeout(res, 100));
      await rtApply(start);
    } else rtSync(true);
    return r;
  };
  window.addEventListener('popstate', () => { if (rtReady && location.hash !== rtCurrent()) rtApply(location.hash); });
  window.addEventListener('hashchange', () => { if (rtReady && location.hash !== rtCurrent()) rtApply(location.hash); });
})();
