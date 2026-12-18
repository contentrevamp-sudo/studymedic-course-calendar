// ---------------------------------------------------------------------------
// "My Dashboard" tab: one person's own batches and sessions.
//   Own batches = batches where the person is the Coordinator or the Team Lead.
//   SuperAdmins and Team Leads can also look at a team member's dashboard
//   ("Viewing" drop-down). Uses the data already loaded for the home page.
// ---------------------------------------------------------------------------

let myState = { who: null, days: 14, batchFilter: 'active', defaultDone: false };

const myEsc = s => (typeof esc === 'function' ? esc(s) : String(s ?? ''));
// People who see every batch may look at anyone's dashboard. Those who see every batch but don't run batches
// themselves (e.g. Manager, Document Controller, Viewer) start on "All".
const myCanViewOthers = () => !!currentUser && scopeAll();
const myAllRoles = () => !!currentUser && scopeAll() && !isSuperAdmin() && !can('batches', 'create');
// "Whole team" covers every batch. SuperAdmins and Managers start there; others start on their own batches.
const MY_ALL = '__all';
const myIsAllView = who => !!currentUser && (who === MY_ALL || (myAllRoles() && who === currentUser.user_id));
const myDefaultWho = () => (currentUser && (isSuperAdmin() || myAllRoles()) ? MY_ALL : currentUser.user_id);
const myNowMin = () => Date.now() / 60000;
const myEnded = s => { const [, e] = sessionUtcRange(s.session_date, s.start_time, s.end_time, s.timezone); return e <= myNowMin(); };
const myMentors = s => s.is_tbc || !(s.mentor_ids || []).length ? '' :
  s.mentor_ids.map(id => (allMentorsCache.find(m => m.id === id) || {}).name).filter(Boolean).join(', ');
const myAddDays = (iso, n) => { const [y, m, d] = iso.split('-').map(Number); const t = new Date(Date.UTC(y, m - 1, d + n)); return t.toISOString().slice(0, 10); };
const myDay = iso => { const [y, m, d] = iso.split('-').map(Number); return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(y, m - 1, d).getDay()]; };
const myTime = s => `${String(s.start_time || '').slice(0, 5)}–${String(s.end_time || '').slice(0, 5)} ${s.timezone || ''}`;
const myUnconfirmed = s => isAwaitingStatus(s.confirmation_status);
const myStatusPill = s => {
  const done = s.confirmation_status === 'Confirmed' && myEnded(s);
  const label = done ? 'Completed' : (s.is_tbc && !isOffSession(s) ? 'Mentor TBC' : s.confirmation_status);
  const cls = done ? 'srch-stage-completed' : s.is_tbc && !isOffSession(s) ? 'srch-st-postponed' : 'srch-st-' + String(s.confirmation_status || '').toLowerCase().replace(/ /g, '-');
  return `<span class="srch-pill ${cls}">${myEsc(label)}</span>`;
};

// Pick whose dashboard to show, then collect their batches and sessions.
function myData() {
  let who = myState.who || myDefaultWho();
  // A saved choice that no longer applies (person removed, or no longer allowed to view others) falls back.
  if (who !== currentUser.user_id && (!myCanViewOthers() || (who !== MY_ALL && !staffCache.some(u => u.user_id === who)))) who = myDefaultWho();
  const roleOf = b => [b.coordinator_id === who && 'Coordinator', b.team_lead_id === who && 'Team Lead'].filter(Boolean).join(' & ');
  const all = myIsAllView(who);
  const batches = allBatchesCache.filter(b => all || b.coordinator_id === who || b.team_lead_id === who)
    .map(b => ({ b, role: all ? [b.coordinator_id && `Coord: ${(staffCache.find(u => u.user_id === b.coordinator_id) || {}).full_name || b.coordinator_id}`, b.team_lead_id && `TL: ${(staffCache.find(u => u.user_id === b.team_lead_id) || {}).full_name || b.team_lead_id}`].filter(Boolean).join(' · ') || 'No coordinator yet' : roleOf(b), stage: batchStage(b) }));
  const ids = new Set(batches.map(x => x.b.id));
  const byId = new Map(batches.map(x => [x.b.id, x.b]));
  // Each batch's own sessions plus, for clubbed batches, the main batch's sessions from the join date.
  // A shared session appears once, listing every one of these batches that attends it.
  const seen = new Map();
  batches.forEach(({ b }) => effectiveBatchSessions(b).forEach(s => {
    const e = seen.get(s.id) || { ...s, _codes: [] };
    if (!e._codes.includes(b.batch_code)) e._codes.push(b.batch_code || b.batch_name);
    seen.set(s.id, e);
  }));
  const sessions = [...seen.values()].sort((a, b) => (a.session_date + a.start_time).localeCompare(b.session_date + b.start_time));
  return { who, batches, sessions, byId };
}

function renderMyDashboard() {
  const box = document.getElementById('home-tab-my');
  if (!box || !currentUser) return;
  const { who, batches, sessions, byId } = myData();
  const today = localDateStr(), wk = myAddDays(today, 6), until = myAddDays(today, myState.days - 1);
  const live = sessions.filter(s => !isOffSession(s));
  const todayList = live.filter(s => s.session_date === today);
  const next7 = live.filter(s => s.session_date >= today && s.session_date <= wk);
  const upcoming = live.filter(s => s.session_date >= today && s.session_date <= until && !(s.session_date === today && myEnded(s)));
  const noMentor7 = next7.filter(s => s.is_tbc || !(s.mentor_ids || []).length);
  const unconf7 = next7.filter(s => !s.is_tbc && (s.mentor_ids || []).length && myUnconfirmed(s));
  const notUpdated = live.filter(s => s.session_date < today || (s.session_date === today && myEnded(s)))
    .filter(s => myUnconfirmed(s) || s.is_tbc);
  const running = batches.filter(x => x.stage === 'Running').length, upc = batches.filter(x => x.stage === 'Upcoming').length;
  const person = who === MY_ALL ? 'Whole team' : who === currentUser.user_id ? currentUser.full_name : (staffCache.find(u => u.user_id === who) || {}).full_name || who;

  // ---- header + person picker
  const team = staffCache.filter(u => u.is_active !== false)
    .sort((a, b) => a.full_name.localeCompare(b.full_name));
  const picker = myCanViewOthers() ? `
    <label class="text-xs font-semibold text-slate-500">Viewing
      <select onchange="myState.who = this.value; renderMyDashboard(); if (typeof prefsSave === 'function') prefsSave()" class="ml-1 border border-slate-300 rounded-lg px-2 py-1.5 text-sm text-slate-800">
        <option value="${MY_ALL}" ${who === MY_ALL ? 'selected' : ''}>All batches (whole team)</option>
        ${myAllRoles() ? '' : `<option value="${myEsc(currentUser.user_id)}" ${who === currentUser.user_id ? 'selected' : ''}>Me (${myEsc(currentUser.full_name)})</option>`}
        ${team.filter(u => u.user_id !== currentUser.user_id).map(u => `<option value="${myEsc(u.user_id)}" ${u.user_id === who ? 'selected' : ''}>${myEsc(u.full_name)} · ${myEsc(roleLabel(u.role))}</option>`).join('')}
      </select></label>` : '';

  const tile = (n, label, sub, tone, target) => `
    <button type="button" ${target ? `onclick="document.getElementById('${target}').scrollIntoView({behavior:'smooth',block:'start'})"` : 'disabled'}
      class="my-tile my-tone-${tone} text-left rounded-xl border px-3 py-2.5 ${target ? 'hover:shadow-md' : 'cursor-default'}">
      <span class="flex items-center justify-between gap-2"><span class="text-[11px] font-bold uppercase tracking-wide opacity-80 leading-tight">${label}</span>
        <span class="text-xl md:text-2xl font-extrabold leading-none">${n}</span></span>
      <span class="block text-xs mt-0.5 opacity-80 truncate">${sub}</span></button>`;

  const apprHtml = typeof chAttnHtml === 'function' ? chAttnHtml(who, new Set(batches.map(x => x.b.id)), myIsAllView(who)) : '';
  if (!batches.length) {
    box.innerHTML = `
      <div class="flex flex-wrap items-center justify-between gap-3 mb-4"><h2 class="text-lg font-bold text-slate-800">Dashboard — ${myEsc(person)}</h2>${picker}</div>
      ${apprHtml ? `<section id="my-attention" class="bg-white rounded-xl border border-violet-200 p-4 mb-4"><h3 class="font-bold text-slate-800 mb-3">⚠️ Needs attention</h3>${apprHtml}</section>` : ''}
      <div id="my-tasks-slot"></div>
      <div id="my-assigned-slot"></div>
      <div class="bg-white rounded-xl border border-slate-200 p-8 text-center text-slate-600">
        <p class="text-3xl mb-2">🗂️</p>
        <p class="font-semibold text-slate-800">${who === currentUser.user_id ? 'No batches are assigned to you yet.' : `${myEsc(person)} has no batches assigned.`}</p>
        <p class="text-sm mt-1">This page shows batches where ${who === currentUser.user_id ? 'you are' : 'they are'} the <b>Coordinator</b> or <b>Team Lead</b>.
          A SuperAdmin or Team Lead can set this with ✎ Edit batch.</p>
        <button type="button" onclick="switchHomeTab('batches')" class="mt-4 px-4 py-2 rounded-lg bg-blue-900 text-white text-sm font-semibold">Go to Course Batches</button>
      </div>`;
    return;
  }

  // ---- session rows (shared by "today" and "upcoming")
  const row = s => {
    const b = byId.get(s.batch_id) || allBatchesCache.find(x => x.id === s.batch_id) || {};
    const m = myMentors(s);
    return `<tr class="hover:bg-slate-50 cursor-pointer" onclick="srchOpenSession('${s.batch_id}','${s.id}')" title="Open this session in its batch">
      <td class="px-3 py-2.5 whitespace-nowrap"><span class="font-semibold text-slate-800">${shortDate(s.session_date)}</span><span class="text-xs text-slate-500"> · ${myDay(s.session_date)}</span></td>
      <td class="px-3 py-2.5 whitespace-nowrap text-slate-700">${myTime(s)}</td>
      <td class="px-3 py-2.5"><span class="font-mono text-xs text-blue-800 font-semibold">${myEsc((s._codes || [b.batch_code]).join(' + '))}</span>${(s._codes || []).length > 1 ? ' <span class="club-tag">Clubbed</span>' : ''}${(s._codes || [b.batch_code]).map(code => { const x = (typeof allBatchesCache !== 'undefined' ? allBatchesCache : []).find(y => y.batch_code === code) || (code === b.batch_code ? b : null);
        return x && x.batch_name ? `<div class="text-xs font-semibold text-slate-800 break-words max-w-[340px]">${myEsc(x.batch_name)}</div>` : ''; }).join('')}<div class="text-[11px] text-slate-500">${myEsc(b.course_name || '')} / ${myEsc(b.stream_name || '')}</div></td>
      <td class="px-3 py-2.5"><span class="font-semibold text-slate-800">${myEsc(s.session_no || '')}</span><div class="text-xs text-slate-600">${myEsc(s.session_name || '')}</div></td>
      <td class="px-3 py-2.5 text-slate-700">${m ? myEsc(m) : '<span class="text-orange-700 font-semibold">Mentor TBC</span>'}</td>
      <td class="px-3 py-2.5">${myStatusPill(s)}</td></tr>`;
  };
  const table = (list, empty) => list.length ? `
    <div class="overflow-x-auto"><table class="w-full text-sm">
      <thead class="bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500"><tr>
        <th class="px-3 py-2 text-left">Date</th><th class="px-3 py-2 text-left">Time</th><th class="px-3 py-2 text-left">Batch</th>
        <th class="px-3 py-2 text-left">Session</th><th class="px-3 py-2 text-left">Mentor</th><th class="px-3 py-2 text-left">Status</th></tr></thead>
      <tbody class="divide-y divide-slate-100">${list.map(row).join('')}</tbody></table></div>`
    : `<p class="px-4 py-6 text-sm text-slate-500 text-center">${empty}</p>`;

  // ---- needs attention
  const attn = [
    ['No mentor yet (next 7 days)', noMentor7, 'Assign a mentor'],
    ['Mentor not confirmed (next 7 days)', unconf7, 'Confirm with the mentor'],
    ['Past sessions still not updated', notUpdated, 'Mark Confirmed, Postponed or Cancelled'],
    ...(typeof canMarkSent === 'function' && canMarkSent() ? [
      ['Changed after sending — send the schedule again', live.filter(s => s.session_date >= today && schedStatusOf(s) === 'Resend needed'), 'Open Schedule Sent'],
      ['Schedule not sent yet (next 7 days)', next7.filter(s => schedStatusOf(s) === 'Not sent'), 'Open Schedule Sent'],
    ] : []),
  ].filter(([, l]) => l.length);
  const attnHtml = apprHtml + (attn.length ? attn.map(([t, l, hint]) => `
    <div class="mb-3 last:mb-0"><p class="text-sm font-bold text-slate-800">${t} <span class="text-red-700">(${l.length})</span> <span class="text-xs font-normal text-slate-500">— ${hint}</span></p>
      <ul class="mt-1 space-y-1">${l.slice(0, 8).map(s => { const b = { batch_code: (s._codes || []).join(' + ') }; return `
        <li><button type="button" onclick="srchOpenSession('${s.batch_id}','${s.id}')" class="text-left text-sm text-blue-800 hover:underline">
          ${shortDate(s.session_date)} · ${myEsc(b.batch_code || '')} · ${myEsc(s.session_no || '')} — ${myEsc(s.session_name || '')}</button></li>`; }).join('')}
        ${l.length > 8 ? `<li class="text-xs text-slate-500">…and ${l.length - 8} more</li>` : ''}</ul></div>`).join('')
    : (apprHtml ? '' : '<p class="text-sm text-emerald-700 font-semibold">✓ Nothing needs attention right now.</p>'));

  // ---- my batches
  const filt = { active: x => ['Running', 'Upcoming'].includes(x.stage), Running: x => x.stage === 'Running', Upcoming: x => x.stage === 'Upcoming', Completed: x => x.stage === 'Completed' || x.stage === 'Dropped', all: () => true };
  const order = { Running: 0, Upcoming: 1, Completed: 2, Dropped: 3 };
  const shown = batches.filter(filt[myState.batchFilter]).sort((a, b) => order[a.stage] - order[b.stage] || String(a.b.start_date).localeCompare(String(b.b.start_date)));
  const pill = (k, label) => `<button type="button" onclick="myState.batchFilter='${k}'; renderMyDashboard()" class="px-3 py-1 rounded-full text-xs font-semibold border ${myState.batchFilter === k ? 'bg-blue-900 text-white border-blue-900' : 'border-slate-300 text-slate-600 hover:bg-slate-50'}">${label} <span class="opacity-75">${batches.filter(filt[k]).length}</span></button>`;
  const card = ({ b, role }) => {
    const all = effectiveBatchSessions(b).filter(s => !isOffSession(s));
    const done = all.filter(s => s.confirmation_status === 'Confirmed' && myEnded(s)).length;
    const pct = all.length ? Math.round(done * 100 / all.length) : 0;
    const nxt = all.find(s => !myEnded(s));
    const tbc = all.filter(s => !myEnded(s) && (s.is_tbc || !(s.mentor_ids || []).length)).length;
    return `<div class="my-card bg-white rounded-xl border border-slate-200 p-4 flex flex-col gap-2">
      <div class="flex items-start justify-between gap-2">
        <div class="min-w-0"><p class="font-mono text-xs font-bold text-blue-800">${myEsc(b.batch_code || '')}</p>
          <p class="font-semibold text-slate-800 text-sm leading-snug break-words">${myEsc(b.batch_name)}</p></div>${batchStageBadge(b)}</div>
      <p class="text-xs text-slate-500">${myEsc(role)} · ${shortDate(b.start_date)} – ${shortDate(b.end_date)}</p>
      ${clubNote(b) ? `<p class="club-note">${myEsc(clubNote(b))}</p>` : ''}
      <div><div class="flex justify-between text-xs text-slate-600 mb-1"><span>${done} of ${all.length} sessions done</span><span>${pct}%</span></div>
        <div class="h-2 rounded-full bg-slate-100 overflow-hidden"><div class="h-full bg-emerald-500" style="width:${pct}%"></div></div></div>
      <p class="text-xs text-slate-700">${nxt ? `<b>Next:</b> ${shortDate(nxt.session_date)} ${String(nxt.start_time).slice(0, 5)} ${myEsc(nxt.timezone || '')} · ${myEsc(nxt.session_no || '')} — ${myEsc(nxt.session_name || '')}` : '<span class="text-slate-500">No upcoming sessions</span>'}</p>
      ${tbc ? `<p class="text-xs font-semibold text-orange-700">${tbc} upcoming session${tbc > 1 ? 's' : ''} without a mentor</p>` : ''}
      <div class="flex gap-2 mt-auto pt-1">
        <button type="button" onclick="openBatchWorkspace('${b.id}')" class="flex-1 px-3 py-1.5 rounded-lg bg-blue-900 text-white text-xs font-semibold">Open schedule →</button>
        ${typeof downloadCourseCalendarPdf === 'function' && can('batches', 'export') ? `<button type="button" onclick="downloadCourseCalendarPdf('${b.id}')" class="px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700" title="Download course calendar (PDF)">⬇ PDF</button>` : ''}
      </div></div>`;
  };

  // ---- upcoming batches (not started yet), soonest first
  const upcomingBatches = batches.filter(x => x.stage === 'Upcoming').sort((a, b) => String(a.b.start_date).localeCompare(String(b.b.start_date)));
  const daysTo = d => Math.round((new Date(d + 'T00:00:00') - new Date(today + 'T00:00:00')) / 864e5);
  const upBatchRow = ({ b, role }) => {
    const ses = effectiveBatchSessions(b).filter(s => !isOffSession(s));
    const first = ses[0];
    const noMentor = ses.filter(s => s.is_tbc || !(s.mentor_ids || []).length).length;
    const unconf = ses.filter(s => s.confirmation_status !== 'Confirmed').length;
    const n = b.start_date ? daysTo(b.start_date) : null;
    const when = n === null ? 'Start date not set' : n === 0 ? 'Starts today' : n === 1 ? 'Starts tomorrow' : `Starts in ${n} days`;
    const ready = !ses.length ? '<span class="text-orange-700 font-semibold">No sessions planned yet</span>'
      : noMentor ? `<span class="text-orange-700 font-semibold">${noMentor} without a mentor</span>`
      : unconf ? `<span class="text-amber-700 font-semibold">${unconf} not confirmed</span>`
      : '<span class="text-emerald-700 font-semibold">✓ All sessions have confirmed mentors</span>';
    return `<li class="py-3 flex flex-wrap items-center justify-between gap-3">
      <div class="min-w-0 flex-1">
        <p class="text-sm"><span class="font-mono text-xs font-bold text-blue-800">${myEsc(b.batch_code || '')}</span>
          <span class="font-semibold text-slate-800 break-words">${myEsc(b.batch_name)}</span></p>
        <p class="text-xs text-slate-500 mt-0.5">${myEsc(role)} · starts ${b.start_date ? shortDate(b.start_date) : '—'} · ${ses.length} session${ses.length === 1 ? '' : 's'} planned${first ? ` · first: ${shortDate(first.session_date)} ${myEsc(first.session_no || '')}` : ''}</p>
        <p class="text-xs mt-0.5">${ready}</p>
      </div>
      <div class="flex items-center gap-2 shrink-0">
        <span class="text-xs font-bold px-2.5 py-1 rounded-full ${n !== null && n <= 7 ? 'bg-orange-100 text-orange-800' : 'bg-indigo-50 text-indigo-800'}">${when}</span>
        <button type="button" onclick="openBatchWorkspace('${b.id}')" class="px-3 py-1.5 rounded-lg bg-blue-900 hover:bg-blue-800 text-white text-xs font-semibold">Open schedule →</button>
      </div></li>`;
  };
  const upBatchesHtml = upcomingBatches.length ? `
    <section id="my-upcoming-batches" class="bg-white rounded-xl border border-slate-200 mb-5">
      <div class="px-4 py-3 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2">
        <h3 class="font-bold text-slate-800">🚀 Upcoming batches <span class="text-sm font-normal text-slate-500">(${upcomingBatches.length}) — not started yet</span></h3>
        <button type="button" onclick="myState.batchFilter='Upcoming'; renderMyDashboard(); document.getElementById('my-batches').scrollIntoView({ behavior: 'smooth' })" class="text-xs font-semibold text-blue-800 hover:underline">Show as cards ↓</button>
      </div>
      <ul class="px-4 divide-y divide-slate-100">${upcomingBatches.slice(0, 8).map(upBatchRow).join('')}</ul>
      ${upcomingBatches.length > 8 ? `<p class="px-4 pb-3 text-xs text-slate-500">…and ${upcomingBatches.length - 8} more — use “Show as cards”.</p>` : ''}
    </section>` : '';

  // ---- key dates (next 60 days)
  const kdUntil = myAddDays(today, 59);
  const kds = (typeof keyDatesCache !== 'undefined' ? keyDatesCache : []).filter(k => {
    const end = k.end_date || k.event_date;
    if (end < today || k.event_date > kdUntil) return false;
    if (k.batch_id) return byId.has(k.batch_id);
    return batches.some(x => x.b.course_name === k.course && x.b.stream_name === k.stream);
  }).sort((a, b) => a.event_date.localeCompare(b.event_date));

  box.innerHTML = `
    <div class="flex flex-wrap items-center justify-between gap-3 mb-4">
      <div><h2 class="text-lg font-bold text-slate-800">${myIsAllView(who) ? 'Dashboard — Whole team' : `Dashboard — ${myEsc(person)}`}</h2>
        <p class="text-xs text-slate-500">${myIsAllView(who) ? 'Every batch in the app' : `Batches where ${who === currentUser.user_id ? 'you are' : 'they are'} the Coordinator or Team Lead`} · updated ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</p></div>
      ${picker}</div>

    <div class="grid grid-cols-2 lg:grid-cols-6 gap-3 mb-5">
      ${tile(running, 'Running batches', `${upc} upcoming`, 'blue', upc ? 'my-upcoming-batches' : 'my-batches')}
      ${tile(todayList.length, 'Sessions today', todayList.length ? 'see below' : 'none today', 'green', 'my-today')}
      ${tile(next7.length, 'Next 7 days', 'sessions scheduled', 'indigo', 'my-upcoming')}
      ${tile(noMentor7.length, 'No mentor', 'in the next 7 days', noMentor7.length ? 'red' : 'grey', 'my-attention')}
      ${tile(unconf7.length, 'Not confirmed', 'in the next 7 days', unconf7.length ? 'amber' : 'grey', 'my-attention')}
      ${tile(notUpdated.length, 'Not updated', 'past sessions', notUpdated.length ? 'red' : 'grey', 'my-attention')}
    </div>

    ${upBatchesHtml}

    <div id="my-tasks-slot"></div>
      <div id="my-assigned-slot"></div>

    <div class="grid lg:grid-cols-3 gap-4 mb-5">
      <section id="my-today" class="lg:col-span-2 bg-white rounded-xl border border-slate-200 overflow-hidden">
        <h3 class="px-4 py-3 border-b border-slate-100 font-bold text-slate-800">📍 Today — ${shortDate(today)}</h3>
        ${table(todayList, 'No sessions today.')}
      </section>
      <section id="my-attention" class="bg-white rounded-xl border border-slate-200 p-4">
        <h3 class="font-bold text-slate-800 mb-3">⚠️ Needs attention</h3>${attnHtml}
      </section>
    </div>

    <section id="my-upcoming" class="bg-white rounded-xl border border-slate-200 overflow-hidden mb-5">
      <div class="px-4 py-3 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2">
        <h3 class="font-bold text-slate-800">🗓 Upcoming sessions <span class="text-sm font-normal text-slate-500">(${upcoming.length})</span></h3>
        <div class="flex gap-1">${[7, 14, 30, 90].map(n => `<button type="button" onclick="myState.days=${n}; renderMyDashboard()" class="px-3 py-1 rounded-full text-xs font-semibold border ${myState.days === n ? 'bg-blue-900 text-white border-blue-900' : 'border-slate-300 text-slate-600 hover:bg-slate-50'}">Next ${n} days</button>`).join('')}</div>
      </div>
      ${table(upcoming, `No sessions in the next ${myState.days} days.`)}
    </section>

    <section id="my-batches" class="mb-5">
      <div class="flex flex-wrap items-center justify-between gap-2 mb-3">
        <h3 class="font-bold text-slate-800">📚 ${myIsAllView(who) ? 'All batches' : 'My batches'} <span class="text-sm font-normal text-slate-500">(${batches.length})</span></h3>
        <div class="flex flex-wrap gap-1">${pill('active', 'Running & upcoming')}${pill('Running', 'Running')}${pill('Upcoming', 'Upcoming')}${pill('Completed', 'Completed / dropped')}${pill('all', 'All')}</div>
      </div>
      ${shown.length ? `<div class="grid sm:grid-cols-2 xl:grid-cols-3 gap-3">${shown.map(card).join('')}</div>` : '<p class="text-sm text-slate-500 bg-white rounded-xl border border-slate-200 p-6 text-center">No batches in this group.</p>'}
    </section>

    <section class="bg-white rounded-xl border border-slate-200 p-4">
      <h3 class="font-bold text-slate-800 mb-2">📌 Key dates — next 60 days</h3>
      ${kds.length ? `<ul class="divide-y divide-slate-100">${kds.map(k => { const b = k.batch_id ? byId.get(k.batch_id) : null; return `
        <li class="py-2 flex flex-wrap justify-between gap-2 text-sm"><span><b>${myEsc(k.label)}</b> · ${b ? myEsc(b.batch_code) : `${myEsc(k.course)} / ${myEsc(k.stream)}`}</span>
          <span class="text-slate-600">${shortDate(k.event_date)}${k.end_date ? ' – ' + shortDate(k.end_date) : ''}</span></li>`; }).join('')}</ul>`
        : '<p class="text-sm text-slate-500">No key dates in the next 60 days.</p>'}
    </section>`;
  if (typeof labelTables === 'function') labelTables(box);
}

// After each home-page load: refresh this tab if it's open, and on the first load
// open it automatically for anyone who has batches of their own.
function myAfterHomeLoad() {
  if (!currentUser) return;
  // (The Dashboard is now always the landing page; enterApp() opens it.)
  myState.defaultDone = true;
}

// "My tasks" panel (tasks.js) fills #my-tasks-slot after each render.
(function () {
  const orig = renderMyDashboard;
  window.renderMyDashboard = function () { const r = orig.apply(this, arguments); if (typeof renderMyTasksPanel === 'function') { renderMyTasksPanel(); renderAssignedPanel(); } return r; };
})();
