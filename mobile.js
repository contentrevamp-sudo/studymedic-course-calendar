// StudyMEDIC Course Calendar — phone support
//  - bottom navigation + "More" menu (phones only)
//  - labels table cells so tables show as cards on phones (see mobile.css)
//  - installable app: manifest, service worker, "Install app" button

const isPhone = () => window.matchMedia('(max-width: 767px)').matches;
const TAB_TITLES = {
  my: 'Dashboard', batches: 'Course Batches', mentors: 'Mentor Occupancy', today: "Today's Live Classes",
  calendar: 'Calendar', report: 'Mentor Assignment Report', streams: 'Streams, Owners & Key Dates',
  activity: 'Activity Log',
  mgmt: 'Management Reports'
};

// ---------- Bottom navigation ----------
function syncMobileNav(tab) {
  document.querySelectorAll('#mobile-nav .mnav-btn').forEach(b => {
    const t = b.dataset.tab;
    const on = t === tab || (t === 'more' && ['mentors', 'streams', 'activity', 'mgmt', 'report'].includes(tab));
    b.classList.toggle('active', on);
  });
  const title = document.getElementById('mobile-tab-title');
  if (title) title.textContent = TAB_TITLES[tab] || '';
  const kpi = document.getElementById('kpi-grid');
  if (kpi) kpi.classList.toggle('m-hide', !['batches', 'today'].includes(tab));
}

function mobileGo(tab) {
  closeMobileMenu();
  const home = document.getElementById('view-home');
  if (home.classList.contains('hidden')) showView('view-home');
  switchHomeTab(tab);
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

// Keep the bottom bar in step whenever a tab changes (desktop tabs, links, etc.).
(function wrapSwitchHomeTab() {
  const original = window.switchHomeTab;
  if (typeof original !== 'function') return;
  window.switchHomeTab = function (tab) { original(tab); syncMobileNav(tab); };
})();

// ---------- "More" menu ----------
function openMobileMenu() {
  const user = document.getElementById('header-user-info');
  document.getElementById('mobile-menu-user').textContent = user ? user.textContent : '';
  const admin = typeof currentUser !== 'undefined' && currentUser && currentUser.role === 'SuperAdmin';
  const manager = admin || (typeof currentUser !== 'undefined' && currentUser && currentUser.role === 'TeamLead');
  document.getElementById('msheet-admin-mentors').classList.toggle('hidden', !manager);
  document.getElementById('msheet-mgmt').classList.toggle('hidden', !(manager || (currentUser && currentUser.role === 'Manager')));
  document.getElementById('msheet-admin-users').classList.toggle('hidden', !admin);
  document.getElementById('msheet-sent').classList.toggle('hidden', !(typeof canMarkSent === 'function' && canMarkSent()));
  document.getElementById('msheet-activity').classList.toggle('hidden', !admin);
  updateInstallOptions();
  document.getElementById('mobile-menu').classList.remove('hidden');
}
function closeMobileMenu() { document.getElementById('mobile-menu').classList.add('hidden'); }

// ---------- Tables as cards: give every cell its column name ----------
function labelTables(root = document) {
  root.querySelectorAll('table').forEach(table => {
    const heads = [...table.querySelectorAll('thead th')].map(th => th.textContent.replace(/\s+/g, ' ').trim());
    if (!heads.length) return;
    table.querySelectorAll('tbody tr').forEach(tr => {
      [...tr.children].forEach((td, i) => {
        if (td.tagName !== 'TD' || td.hasAttribute('colspan')) return;
        td.setAttribute('data-label', heads[i] || '');
        // Keep a cell's parts together as one value on the right-hand side of the card.
        const parts = [...td.childNodes].filter(n => n.nodeType === 1 || n.textContent.trim());
        if (parts.length > 1 && !(parts.length === 1 && parts[0].classList?.contains('m-val'))) {
          const wrap = document.createElement('div');
          wrap.className = 'm-val';
          [...td.childNodes].forEach(n => wrap.appendChild(n));
          td.appendChild(wrap);
        }
        // Hide empty cells ("-" or blank) on phones to keep cards short.
        const empty = !td.querySelector('button, select, input, a') && ['', '-', '—'].includes(td.textContent.trim());
        td.classList.toggle('m-empty', empty);
      });
    });
  });
}
let __labelTimer = null;
new MutationObserver(() => { clearTimeout(__labelTimer); __labelTimer = setTimeout(labelTables, 30); })
  .observe(document.body, { childList: true, subtree: true });

// When switching between phone and desktop width, redraw the calendar in the right style.
window.matchMedia('(max-width: 767px)').addEventListener('change', () => {
  if (typeof activeHomeTab !== 'undefined' && activeHomeTab === 'calendar' && typeof renderCalendar === 'function') renderCalendar();
});

// ---------- Install as an app ----------
let deferredInstall = null;
const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent);

window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferredInstall = e; updateInstallOptions(); });
window.addEventListener('appinstalled', () => { deferredInstall = null; updateInstallOptions(); });

function updateInstallOptions() {
  const btn = document.getElementById('msheet-install');
  const hint = document.getElementById('msheet-ios-hint');
  if (!btn || !hint) return;
  btn.classList.toggle('hidden', !deferredInstall || isStandalone());
  hint.classList.toggle('hidden', !(isIOS() && !isStandalone()));
}
async function installApp() {
  if (!deferredInstall) return;
  deferredInstall.prompt();
  await deferredInstall.userChoice;
  deferredInstall = null;
  updateInstallOptions();
  closeMobileMenu();
}

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
}

syncMobileNav('batches');
