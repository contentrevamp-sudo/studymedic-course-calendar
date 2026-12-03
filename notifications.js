// StudyMEDIC Course Calendar — notification bell
// Alerts are worked out from data the app has already loaded (no new tables):
//   • upcoming sessions with no mentor (TBC)                         next 7 days
//   • upcoming sessions not yet confirmed                            next 3 days
//   • sessions booked with a mentor who is no longer Active          upcoming
//   • a mentor double-booked (overlapping sessions)                  next 14 days
//   • key dates (exam date, results…) coming up                      next 14 days
//   • SuperAdmin only: failed sign-in attempts                       last 24 hours
// Each user only sees alerts for the batches they can see. "Read" alerts are remembered on this
// device; an alert comes back as new if its details change (e.g. a different date).

const NOTIF_REFRESH_MS = 2 * 60 * 1000;
const notifState = { items: [], open: false, timer: null, lastUnread: 0 };

const notifReadKey = () => `sm_notif_read_${currentUser ? currentUser.user_id : 'anon'}`;
function notifReadSet() { try { return new Set(JSON.parse(localStorage.getItem(notifReadKey()) || '[]')); } catch (e) { return new Set(); } }
function notifSaveRead(set) { try { localStorage.setItem(notifReadKey(), JSON.stringify([...set].slice(-500))); } catch (e) { /* storage unavailable */ } }

function notifDaysUntil(dateStr) {
  const t = new Date(localDateStr() + 'T00:00:00'), d = new Date(dateStr + 'T00:00:00');
  return Math.round((d - t) / 86400000);
}
function notifWhen(dateStr) {
  const n = notifDaysUntil(dateStr);
  return n === 0 ? 'Today' : n === 1 ? 'Tomorrow' : n < 0 ? `${-n} day${n === -1 ? '' : 's'} ago` : `In ${n} days`;
}

async function buildNotifications() {
  const items = [];
  const today = localDateStr();
  const inDays = n => addDays(today, n);
  const liveBatch = id => { const b = allBatchesCache.find(x => x.id === id); return !b || !['Dropped', 'Completed'].includes(batchStage(b)); };
  const visible = b => (!visibleBatchIds || visibleBatchIds.size === 0 || visibleBatchIds.has(b)) && liveBatch(b);
  const batch = id => allBatchesCache.find(b => b.id === id);
  const bName = id => { const b = batch(id); return b ? (b.batch_code || b.batch_name) : 'batch'; };
  const mentorById = id => allMentorsCache.find(m => m.id === id);
  const upcoming = allSessionsCache.filter(s => s.confirmation_status !== 'Cancelled' && s.session_date >= today && visible(s.batch_id));
  const slot = s => fmtSlot(s.session_date, s.start_time, s.end_time, s.timezone);
  const label = s => `${s.session_no || 'Session'}${s.session_name ? ' “' + s.session_name + '”' : ''}`;

  // 1. No mentor yet
  upcoming.filter(s => s.session_date <= inDays(7) && (s.is_tbc || !(s.mentor_ids || []).length)).forEach(s => {
    const n = notifDaysUntil(s.session_date);
    items.push({ key: `tbc:${s.id}:${s.session_date}:${s.start_time}`, sev: n <= 2 ? 'high' : 'med', ico: '👤',
      title: `No mentor assigned · ${bName(s.batch_id)}`, text: `${label(s)} — ${slot(s)}`, when: notifWhen(s.session_date), sort: s.session_date,
      open: () => calOpenSession(s.batch_id, s.id) });
  });
  // 2. Not confirmed yet (mentor assigned)
  upcoming.filter(s => s.session_date <= inDays(3) && !s.is_tbc && (s.mentor_ids || []).length && ['To be confirmed', 'Pending'].includes(s.confirmation_status)).forEach(s => {
    items.push({ key: `unconf:${s.id}:${s.session_date}:${s.confirmation_status}`, sev: notifDaysUntil(s.session_date) <= 1 ? 'high' : 'med', ico: '⏳',
      title: `Not confirmed yet · ${bName(s.batch_id)}`, text: `${label(s)} — ${slot(s)} (${s.confirmation_status})`, when: notifWhen(s.session_date), sort: s.session_date,
      open: () => calOpenSession(s.batch_id, s.id) });
  });
  // 3. Mentor no longer Active but still booked
  upcoming.filter(s => !s.is_tbc).forEach(s => {
    (s.mentor_ids || []).map(mentorById).filter(m => m && m.status !== 'Active').forEach(m => {
      items.push({ key: `inactive:${s.id}:${m.id}:${m.status}`, sev: 'high', ico: '🚫',
        title: `${m.name} is ${typeof mentorStatusLabel === 'function' ? mentorStatusLabel(m.status) : m.status}`,
        text: `Still booked for ${label(s)} · ${bName(s.batch_id)} — ${slot(s)}. Reassign the session.`, when: notifWhen(s.session_date), sort: s.session_date,
        open: () => calOpenSession(s.batch_id, s.id) });
    });
  });
  // 4. Double bookings (same doctor, overlapping times) in the next 14 days
  const byDoctor = new Map();
  allSessionsCache.filter(s => s.confirmation_status !== 'Cancelled' && !s.is_tbc && s.session_date >= today && s.session_date <= inDays(14)).forEach(s => {
    (s.mentor_ids || []).forEach(id => {
      const m = mentorById(id); if (!m) return;
      const k = String(m.name).trim().toLowerCase();
      if (!byDoctor.has(k)) byDoctor.set(k, { name: m.name, list: [] });
      byDoctor.get(k).list.push({ s, r: sessionUtcRange(s.session_date, s.start_time, s.end_time, s.timezone) });
    });
  });
  byDoctor.forEach(({ name, list }) => {
    list.sort((a, b) => a.r[0] - b.r[0]);
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length && list[j].r[0] < list[i].r[1]; j++) {
      const a = list[i].s, b = list[j].s;
      if (a.id === b.id || (!visible(a.batch_id) && !visible(b.batch_id))) continue;
      items.push({ key: `clash:${[a.id, b.id].sort().join(':')}:${a.session_date}${a.start_time}${b.session_date}${b.start_time}`, sev: 'high', ico: '⚠️',
        title: `${name} is double-booked`, text: `${label(a)} (${bName(a.batch_id)}) and ${label(b)} (${bName(b.batch_id)}) overlap — ${slot(a)}`,
        when: notifWhen(a.session_date), sort: a.session_date, open: () => calOpenSession(visible(a.batch_id) ? a.batch_id : b.batch_id, visible(a.batch_id) ? a.id : b.id) });
    }
  });
  // 5. Key dates coming up
  (keyDatesCache || []).filter(k => k.event_date >= today && k.event_date <= inDays(14)).forEach(k => {
    const batches = k.batch_id ? [batch(k.batch_id)].filter(Boolean) : allBatchesCache.filter(b => keyDateAppliesTo(k, b));
    const mine = batches.filter(b => visible(b.id));
    if (!mine.length) return;
    const n = notifDaysUntil(k.event_date);
    items.push({ key: `kd:${k.id}:${k.event_date}`, sev: n <= 3 ? 'med' : 'info', ico: '📌',
      title: `${k.label} · ${k.batch_id ? bName(k.batch_id) : k.course + ' / ' + k.stream}`,
      text: `${typeof niceDate === 'function' ? niceDate(k.event_date) : k.event_date}${k.batch_id ? '' : ` — all batches of this stream (${mine.length})`}${k.notes ? ' · ' + k.notes : ''}`,
      when: notifWhen(k.event_date), sort: k.event_date, open: () => openBatchWorkspace(mine[0].id) });
  });
  // 6. Failed sign-ins (SuperAdmin)
  if (currentUser && currentUser.role === 'SuperAdmin') {
    const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
    const { data } = await db.from('activity_log').select('id, at, user_id, summary').eq('action', 'Sign-in failed').gte('at', since).order('at', { ascending: false }).limit(50);
    if (data && data.length) {
      const who = [...new Set(data.map(r => r.user_id))];
      items.push({ key: `signin:${data[0].id}`, sev: data.length >= 5 ? 'high' : 'med', ico: '🔐',
        title: `${data.length} failed sign-in attempt${data.length === 1 ? '' : 's'} in the last 24 hours`,
        text: `User ID${who.length === 1 ? '' : 's'}: ${who.slice(0, 5).join(', ')}${who.length > 5 ? '…' : ''}`, when: 'Last 24 hours', sort: today,
        open: () => { showView('view-home'); actState.action = 'Sign-in failed'; switchHomeTab('activity'); } });
    }
  }
  const rank = { high: 0, med: 1, info: 2 };
  items.sort((a, b) => rank[a.sev] - rank[b.sev] || String(a.sort).localeCompare(String(b.sort)));
  return items;
}

async function refreshNotifications() {
  if (!currentUser || typeof db === 'undefined' || !db) return;
  try { notifState.items = await buildNotifications(); } catch (e) { console.warn('Notifications', e); return; }
  const read = notifReadSet();
  // Forget read marks for alerts that no longer exist, so storage stays small.
  const live = new Set(notifState.items.map(i => i.key));
  const kept = new Set([...read].filter(k => live.has(k)));
  if (kept.size !== read.size) notifSaveRead(kept);
  drawNotificationBell(kept);
  if (notifState.open) drawNotificationPanel(kept);
}

function drawNotificationBell(read) {
  read = read || notifReadSet();
  const unread = notifState.items.filter(i => !read.has(i.key)).length;
  document.querySelectorAll('.nb-badge').forEach(b => { b.textContent = unread > 99 ? '99+' : String(unread); b.classList.toggle('hidden', unread === 0); });
  document.querySelectorAll('.nb-btn').forEach(btn => {
    btn.setAttribute('aria-label', unread ? `Notifications: ${unread} new` : 'Notifications');
    if (unread > notifState.lastUnread) { btn.classList.remove('has-new'); void btn.offsetWidth; btn.classList.add('has-new'); }
  });
  notifState.lastUnread = unread;
}

function drawNotificationPanel(read) {
  read = read || notifReadSet();
  const panel = document.getElementById('nb-panel');
  if (!panel) return;
  const unread = notifState.items.filter(i => !read.has(i.key)).length;
  panel.innerHTML = `
    <div class="flex items-center justify-between px-4 py-3">
      <div><p class="text-sm font-bold" style="color:var(--pv-text,#0f172a)">Notifications</p>
        <p class="text-[11px]" style="color:var(--pv-muted,#64748b)">${notifState.items.length ? `${unread} new · ${notifState.items.length} in total` : 'Nothing needs attention'}</p></div>
      ${unread ? `<button type="button" onclick="markAllNotificationsRead()" class="text-xs font-semibold" style="color:var(--pv-accent-text,#1d4ed8)">Mark all as read</button>` : ''}
    </div>
    ${notifState.items.length ? notifState.items.map((it, i) => `
      <div class="nb-item ${read.has(it.key) ? '' : 'unread'}" role="button" tabindex="0" onclick="openNotification(${i})" onkeydown="if (event.key === 'Enter') openNotification(${i})">
        <div class="nb-ico ${it.sev}">${it.ico}</div>
        <div class="min-w-0 flex-1">
          <div class="nb-title">${esc(it.title)}</div>
          <div class="nb-text">${esc(it.text)}</div>
          <div class="nb-when">${esc(it.when)}</div>
        </div>
      </div>`).join('')
      : `<div class="px-4 py-8 text-center text-sm" style="color:var(--pv-muted,#64748b)">✓ All clear. Sessions in the next week have mentors, nothing is double-booked, and no key dates are close.</div>`}
    <div class="px-4 py-2 text-[11px]" style="border-top:1px solid var(--pv-border,#e2e8f0);color:var(--pv-faint,#94a3b8)">Checks the next 7 days for missing mentors, 3 days for unconfirmed sessions and 14 days for double bookings and key dates. Updates every 2 minutes.</div>`;
}

function toggleNotifications(ev) {
  if (ev) ev.stopPropagation();
  const panel = document.getElementById('nb-panel');
  const anchor = ev && ev.currentTarget ? ev.currentTarget.closest('.nb-wrap') : document.querySelector('.nb-wrap');
  if (!panel || !anchor) return;
  if (notifState.open && panel.parentElement === anchor) return closeNotifications();
  anchor.appendChild(panel);
  notifState.open = true;
  panel.classList.remove('hidden');
  drawNotificationPanel();
  refreshNotifications();
}
function closeNotifications() {
  const panel = document.getElementById('nb-panel');
  if (panel) panel.classList.add('hidden');
  notifState.open = false;
}
function openNotification(i) {
  const it = notifState.items[i];
  if (!it) return;
  const read = notifReadSet(); read.add(it.key); notifSaveRead(read);
  drawNotificationBell(read);
  closeNotifications();
  try { it.open && it.open(); } catch (e) { console.warn(e); }
}
function markAllNotificationsRead() {
  const read = notifReadSet();
  notifState.items.forEach(i => read.add(i.key));
  notifSaveRead(read);
  drawNotificationBell(read);
  drawNotificationPanel(read);
}

document.addEventListener('click', e => {
  if (!notifState.open) return;
  if (!e.target.closest('#nb-panel') && !e.target.closest('.nb-btn')) closeNotifications();
});
document.addEventListener('keydown', e => { if (e.key === 'Escape' && notifState.open) closeNotifications(); });

// Refresh after the dashboard loads, and every 2 minutes while signed in.
if (typeof loadHomeDashboard === 'function') {
  const __origLoadHome = loadHomeDashboard;
  loadHomeDashboard = async function (...args) {
    const r = await __origLoadHome.apply(this, args);
    refreshNotifications();
    return r;
  };
}
clearInterval(notifState.timer);
setTimeout(refreshNotifications, 1500);
notifState.timer = setInterval(() => { if (document.visibilityState === 'visible') refreshNotifications(); }, NOTIF_REFRESH_MS);
