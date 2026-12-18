// StudyMEDIC Course Calendar — service worker.
// Network first: the app always loads the newest version when online.
// The saved copy of the page and scripts is used only when the phone is offline.
// Database calls (Supabase) are never cached.
const CACHE = 'sm-calendar-v58';
const SHELL = ['/', '/rbac.js', '/app.js', '/modules.js', '/mentors-admin.js', '/batches-admin.js', '/catalog-admin.js', '/reports.js', '/coursecal.js', '/search.js', '/my.js', '/kpi.js', '/prefs.js', '/sent.js', '/approvals.js', '/router.js', '/users-admin.js', '/mentordir.js', '/tasks.js', '/todo.js', '/teamdir.js', '/sidebar.js', '/dateinput.js', '/notifications.js', '/theme-toggle.js', '/theme.css', '/mobile.js', '/planned.js', '/subs.js', '/mobile.css', '/manifest.webmanifest', '/icons/icon-192.png', '/icons/logo-header.png', '/icons/logo-full.png', '/icons/favicon-32.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;
  e.respondWith(
    fetch(req)
      .then(res => {
        if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
        return res;
      })
      .catch(() => caches.match(req).then(hit => hit || (req.mode === 'navigate' ? caches.match('/') : undefined))
        .then(hit => hit || new Response('You are offline. Connect to the internet and try again.', { status: 503, headers: { 'Content-Type': 'text/plain' } })))
  );
});
