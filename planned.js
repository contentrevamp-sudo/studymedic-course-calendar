// ==================== PLANNED PAGES (menu placeholders) ====================
// Pages agreed for the menu whose features are still to be designed. Each one has a menu item and a
// "coming soon" page. They are not registered as permission modules yet, so only Super Admins see them
// (rbac.js: a page without a module is Super Admin only). When a page is built, it gets registerModule()
// with its real actions, and access is granted in Manage Users → Roles & Permissions.

const PLANNED_PAGES = {
  mentordir: { title: 'Mentor Directory', group: 'Mentor Hub', ico: '📇' },
  payout: { title: 'Mentor Payout', group: 'Mentor Hub', ico: '💳' },
  teamdir: { title: 'Team Directory', group: 'Team Management', ico: '🧑‍🤝‍🧑' },
  tasks: { title: 'Task Assignments', group: 'Team Management', ico: '✅' },
  kra: { title: 'Performance & KRA', group: 'Team Management', ico: '🎯' },
  errors: { title: 'Error Tracker', group: 'Team Management', ico: '🐞' },
  pulse: { title: 'Weekly Pulse Report', group: 'Team Management', ico: '📈' },
  concerns: { title: 'Students Concern Tracker', group: 'Reports & Key Details', ico: '🎓' },
  budget: { title: 'Budget Forecast', group: 'MIS & Budget', ico: '📊' },
  opex: { title: 'Opex Management', group: 'MIS & Budget', ico: '🧾' },
  capex: { title: 'Capex Management', group: 'MIS & Budget', ico: '🏗️' },
  subs: { title: 'Subscriptions & Renewals', group: 'MIS & Budget', ico: '🔁' }
};

(function setUpPlannedPages() {
  const strip = document.getElementById('tab-btn-access')?.parentElement;
  const holder = document.getElementById('home-tab-access')?.parentElement;
  Object.entries(PLANNED_PAGES).forEach(([key, p]) => {
    if (!HOME_TABS.includes(key)) HOME_TABS.push(key);
    if (strip && !document.getElementById(`tab-btn-${key}`)) {
      const b = document.createElement('button');
      b.id = `tab-btn-${key}`; b.className = 'hidden px-4 py-2.5 text-sm font-semibold border-b-2 border-transparent text-slate-500 hover:text-slate-800';
      b.textContent = p.title; b.onclick = () => switchHomeTab(key);
      strip.appendChild(b);
    }
    if (holder && !document.getElementById(`home-tab-${key}`)) {
      const d = document.createElement('div'); d.id = `home-tab-${key}`; d.className = 'hidden';
      holder.appendChild(d);
    }
    if (typeof SB_TITLES !== 'undefined') SB_TITLES[key] = [p.group, p.title];
    if (typeof TAB_TITLES !== 'undefined') TAB_TITLES[key] = p.title;
  });
})();

function renderPlannedPage(key) {
  const p = PLANNED_PAGES[key], box = document.getElementById(`home-tab-${key}`);
  if (!p || !box) return;
  box.innerHTML = `<div class="bg-white rounded-xl border border-slate-200 shadow-sm p-8 sm:p-12 text-center">
    <div class="text-5xl mb-3" aria-hidden="true">${p.ico}</div>
    <p class="text-xs font-bold uppercase tracking-wider text-slate-500">${esc(p.group)}</p>
    <h2 class="text-2xl font-bold text-slate-900 mt-1">${esc(p.title)}</h2>
    <p class="text-sm text-slate-600 mt-2 max-w-xl mx-auto">This page is planned. What it will do is still to be agreed.</p>
    <span class="inline-block mt-4 px-3 py-1 rounded-full bg-amber-100 text-amber-800 text-xs font-semibold">Coming soon</span>
    <p class="text-xs text-slate-500 mt-4">Only Super Admins can see this page for now. Once it is built, choose who can use it in Manage Users → Roles &amp; Permissions.</p>
  </div>`;
}
