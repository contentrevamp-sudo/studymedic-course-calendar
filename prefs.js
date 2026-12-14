// ---------------------------------------------------------------------------
// Navigation preferences, saved on this device for each user.
//  Saved here:   the Dashboard workspace ("Viewing": whole team / me / a person)
//                and the last-used filters on each page.
//  Saved elsewhere: sidebar collapsed/expanded (sidebar.js), light/dark theme (theme-toggle.js).
//  Never saved:  which page was open and which sidebar groups were open; every
//                sign-in starts on the Dashboard with all groups closed.
// ---------------------------------------------------------------------------

const PREFS_VERSION = 1;
const prefsKey = () => `sm_prefs:${(currentUser && currentUser.user_id) || 'anon'}`;
let prefsPendingMentorCourse = null;

function prefsSnapshot() {
  const pick = (obj, keys) => keys.reduce((o, k) => { if (obj && obj[k] !== undefined) o[k] = obj[k]; return o; }, {});
  const val = id => { const el = document.getElementById(id); return el ? el.value : undefined; };
  return {
    v: PREFS_VERSION,
    workspace: typeof myState !== 'undefined' ? myState.who : null,
    my: typeof myState !== 'undefined' ? pick(myState, ['days', 'batchFilter']) : {},
    batches: { stage: typeof batchStageFilter !== 'undefined' ? batchStageFilter : 'all', owner: typeof batchOwnerScope !== 'undefined' ? batchOwnerScope : null },
    calendar: typeof calState !== 'undefined' ? pick(calState, ['course', 'stream', 'mentor', 'showSessions', 'showKeyDates', 'showCancelled']) : {},
    report: typeof repState !== 'undefined' ? pick(repState, ['preset', 'from', 'to', 'course', 'gap', 'perDay', 'weekHours', 'view']) : {},
    mentors: { course: prefsPendingMentorCourse || val('filter-mentor-course'), status: val('filter-mentor-status') }
  };
}

function prefsSave() {
  if (!currentUser) return;
  try { localStorage.setItem(prefsKey(), JSON.stringify(prefsSnapshot())); } catch (_) { /* storage unavailable */ }
}

// Called once at sign-in, before the first page is drawn.
function prefsRestore() {
  let p = null;
  try { p = JSON.parse(localStorage.getItem(prefsKey()) || 'null'); } catch (_) { p = null; }
  if (!p || p.v !== PREFS_VERSION) return;
  if (typeof myState !== 'undefined') {
    if (p.workspace) myState.who = p.workspace;
    if (p.my && Number(p.my.days) > 0) myState.days = Number(p.my.days);
    if (p.my && p.my.batchFilter) myState.batchFilter = p.my.batchFilter;
  }
  if (p.batches && p.batches.stage && typeof batchStageFilter !== 'undefined') batchStageFilter = p.batches.stage;
  if (p.batches && ['mine', 'all'].includes(p.batches.owner) && typeof batchOwnerScope !== 'undefined') batchOwnerScope = p.batches.owner;
  if (p.calendar && typeof calState !== 'undefined') Object.assign(calState, p.calendar);
  if (p.report && typeof repState !== 'undefined') Object.assign(repState, p.report);
  if (p.mentors) {
    const st = document.getElementById('filter-mentor-status');
    if (st && p.mentors.status && [...st.options].some(o => o.value === p.mentors.status)) st.value = p.mentors.status;
    // The course list is filled after the data loads; apply it then.
    if (p.mentors.course && p.mentors.course !== 'ALL') prefsPendingMentorCourse = p.mentors.course;
  }
}

(function prefsWire() {
  const rf = window.refreshMentorCourseFilter;
  if (typeof rf === 'function') window.refreshMentorCourseFilter = function () {
    rf.apply(this, arguments);
    if (prefsPendingMentorCourse) {
      const sel = document.getElementById('filter-mentor-course');
      if (sel && [...sel.options].some(o => o.value === prefsPendingMentorCourse)) sel.value = prefsPendingMentorCourse;
      prefsPendingMentorCourse = null;
    }
  };
  // Save shortly after any click or change on the pages (filter pills, drop-downs, ticks).
  let t = null;
  const later = () => { clearTimeout(t); t = setTimeout(prefsSave, 400); };
  ['click', 'change'].forEach(ev => document.addEventListener(ev, e => {
    if (e.target.closest && e.target.closest('#view-home')) later();
  }, true));
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') prefsSave(); });
  window.addEventListener('pagehide', prefsSave);
  const lo = window.handleLogout;
  if (typeof lo === 'function') window.handleLogout = function () { prefsSave(); return lo.apply(this, arguments); };
})();
