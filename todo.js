// ==================== MY TO-DO (personal list) ====================
// A private to-do list for each person (table `todos`, migration 020 — nobody else can see it, not even Super Admins).
// Ideas taken from the usual tools:
//   Todoist        – quick add in plain words: "Call Ajay tomorrow 5pm !1 #MRCS every week"
//   Google Tasks   – subtasks, notes, tick with Undo
//   Asana / ClickUp – smart lists (Today, Upcoming, Overdue), own lists, priorities, repeats
//   Jira / monday.com – board view (To do / In progress / Done) with drag and drop
// "Team tasks" shows the Task Assignments given to you (tasks.js) so everything is in one place.

registerModule({ key: 'my_todo', name: 'My To-Do', category: 'Dashboard', description: 'Personal, private to-do list (each person sees only their own)', actions: ['view'], sort: 12, tabs: ['todo'] });

const TD_PRI = { 1: { l: 'P1', name: 'Urgent', c: '#dc2626' }, 2: { l: 'P2', name: 'High', c: '#ea580c' }, 3: { l: 'P3', name: 'Medium', c: '#2563eb' }, 4: { l: 'P4', name: 'No priority', c: '#94a3b8' } };
const TD_REPEAT = { none: 'Does not repeat', daily: 'Every day', weekdays: 'Every weekday (Mon–Fri)', weekly: 'Every week', monthly: 'Every month' };
const TD_SMART = [['inbox', 'Inbox', '📥'], ['today', 'Today', '📅'], ['upcoming', 'Upcoming', '🗓'], ['overdue', 'Overdue', '⏰'], ['team', 'Team tasks', '🤝'], ['done', 'Completed', '✅']];
let todosCache = null;
const tdo = { list: 'today', view: 'list', sort: 'smart', showDone: false, sel: null, extra: [], undo: null, parsed: null };

const todoKey = () => `sm_todo:${currentUser ? currentUser.user_id : ''}`;
function todoLoadPrefs() {
  try { const p = JSON.parse(localStorage.getItem(todoKey()) || '{}'); Object.assign(tdo, { list: p.list || 'today', view: p.view || 'list', sort: p.sort || 'smart', extra: p.extra || [] }); } catch (_) {}
}
function todoSavePrefs() { try { localStorage.setItem(todoKey(), JSON.stringify({ list: tdo.list, view: tdo.view, sort: tdo.sort, extra: tdo.extra })); } catch (_) {} }

async function loadTodos() {
  const { data, error } = await db.from('todos').select('*').order('sort_order', { ascending: true });
  todosCache = error ? [] : (data || []);
  updateTodoBadge();
  return !error;
}
const todoTop = () => (todosCache || []).filter(t => !t.parent_id);
const todoSubs = id => (todosCache || []).filter(t => t.parent_id === id).sort((a, b) => a.sort_order - b.sort_order);
const todoOpen = t => t.status !== 'done';
const todoToday = () => localDateStr();
const todoIsOverdue = t => todoOpen(t) && t.due_date && t.due_date < todoToday();
const todoIsToday = t => todoOpen(t) && t.due_date === todoToday();
const todoLists = () => [...new Set(['Inbox', ...todoTop().map(t => t.list_name), ...tdo.extra])].sort((a, b) => (a === 'Inbox' ? -1 : b === 'Inbox' ? 1 : a.localeCompare(b)));

function updateTodoBadge() {
  const n = todoTop().filter(t => todoIsOverdue(t) || todoIsToday(t)).length;
  const over = todoTop().some(todoIsOverdue);
  const b = document.getElementById('sb-todo-badge');
  if (b) { b.textContent = n; b.classList.toggle('hidden', !n); b.classList.toggle('is-alert', over); }
}

// ---------- quick add: understand plain words ----------
const TD_DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
function todoParse(text) {
  let s = ' ' + String(text || '') + ' ';
  const out = { due_date: null, due_time: null, priority: null, list_name: null, recurrence: null, chips: [] };
  const take = re => { const m = s.match(re); if (m) s = s.replace(m[0], ' '); return m; };
  const today = todoToday();
  let m;
  if ((m = take(/\s(?:!|p)([1-4])(?=\s)/i))) { out.priority = +m[1]; out.chips.push(`${TD_PRI[out.priority].l} ${TD_PRI[out.priority].name}`); }
  if ((m = take(/\s#([^\s#]{1,40})(?=\s)/))) { out.list_name = m[1].replace(/_/g, ' '); out.chips.push(`# ${out.list_name}`); }
  if ((m = take(/\severy\s+(day|weekday|week|month)(?=\s)/i))) {
    out.recurrence = { day: 'daily', weekday: 'weekdays', week: 'weekly', month: 'monthly' }[m[1].toLowerCase()];
    out.chips.push(`↻ ${TD_REPEAT[out.recurrence]}`);
  }
  if ((m = take(/\s(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)(?=\s)/i)) || (m = take(/\sat\s+(\d{1,2})(?::(\d{2}))?(?=\s)/i)) || (m = take(/\s(\d{1,2}):(\d{2})(?=\s)/))) {
    let h = +m[1]; const mi = +(m[2] || 0), ap = (m[3] || '').toLowerCase();
    if (ap === 'pm' && h < 12) h += 12; if (ap === 'am' && h === 12) h = 0;
    if (h < 24 && mi < 60) { out.due_time = `${String(h).padStart(2, '0')}:${String(mi).padStart(2, '0')}`; out.chips.push(`🕑 ${out.due_time}`); }
  }
  const d = (re, fn) => { if (out.due_date) return; const x = take(re); if (x) out.due_date = fn(x); };
  d(/\s(today|tod)(?=\s)/i, () => today);
  d(/\s(tomorrow|tmr|tmrw)(?=\s)/i, () => addDays(today, 1));
  d(/\snext\s+week(?=\s)/i, () => { const w = new Date(today + 'T00:00:00').getDay(); return addDays(today, ((8 - w) % 7) || 7); });
  d(/\sin\s+(\d{1,3})\s+(day|days|week|weeks)(?=\s)/i, x => addDays(today, +x[1] * (/week/i.test(x[2]) ? 7 : 1)));
  d(new RegExp(`\\s(?:on\\s+)?(?:next\\s+)?(${TD_DAYS.map(w => `${w}|${w.slice(0, 3)}`).join('|')})(?=\\s)`, 'i'), x => {
    const want = TD_DAYS.findIndex(w => w.startsWith(x[1].toLowerCase().slice(0, 3)));
    const now = new Date(today + 'T00:00:00').getDay();
    return addDays(today, ((want - now + 7) % 7) || 7);
  });
  d(/\s(\d{1,2})[-\s]?(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*(?:[-\s](\d{4}))?(?=\s)/i, x => {
    const mo = MON3.findIndex(n => n.toLowerCase() === x[2].toLowerCase().slice(0, 3));
    let y = +(x[3] || today.slice(0, 4));
    let iso = `${y}-${String(mo + 1).padStart(2, '0')}-${String(+x[1]).padStart(2, '0')}`;
    if (!x[3] && iso < today) iso = `${y + 1}${iso.slice(4)}`;
    return iso;
  });
  d(/\s(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?(?=\s)/, x => {
    let y = x[3] ? +x[3] : +today.slice(0, 4); if (y < 100) y += 2000;
    let iso = `${y}-${String(+x[2]).padStart(2, '0')}-${String(+x[1]).padStart(2, '0')}`;
    if (!x[3] && iso < today) iso = `${y + 1}${iso.slice(4)}`;
    return iso;
  });
  if (out.recurrence && !out.due_date) out.due_date = today;
  if (out.due_date) out.chips.unshift(`📅 ${todoDueLabel(out.due_date)}`);
  out.title = s.replace(/\s+/g, ' ').trim();
  return out;
}
function todoDueLabel(iso) {
  const n = tkDays(todoToday(), iso) * (iso < todoToday() ? -1 : 1);
  if (iso === todoToday()) return 'Today';
  if (iso === addDays(todoToday(), 1)) return 'Tomorrow';
  if (iso === addDays(todoToday(), -1)) return 'Yesterday';
  const dt = new Date(iso + 'T00:00:00');
  if (n > 1 && n < 7) return dt.toLocaleDateString('en-GB', { weekday: 'long' });
  return fmtDMY(iso);
}

// ---------- page ----------
async function renderTodoPage() {
  const box = document.getElementById('home-tab-todo');
  if (!box) return;
  if (!todosCache) { todoLoadPrefs(); box.innerHTML = '<div class="bg-white rounded-xl border border-slate-200 p-8 text-sm text-slate-500">Loading your to-dos…</div>'; await loadTodos(); }
  if (tdo.list === 'team' && !tasksCache) await loadTasks();
  const top = todoTop(), lists = todoLists();
  const counts = {
    inbox: top.filter(t => todoOpen(t) && t.list_name === 'Inbox').length, today: top.filter(t => todoIsToday(t) || todoIsOverdue(t)).length,
    upcoming: top.filter(t => todoOpen(t) && t.due_date > todoToday() && t.due_date <= addDays(todoToday(), 7)).length, overdue: top.filter(todoIsOverdue).length,
    team: (tasksCache || []).filter(t => t.assigned_to === currentUser.user_id && tkOpen(t)).length, done: top.filter(t => !todoOpen(t) && String(t.done_at).slice(0, 10) >= addDays(todoToday(), -30)).length
  };
  const title = tdo.list.startsWith('L:') ? tdo.list.slice(2) : (TD_SMART.find(x => x[0] === tdo.list) || [])[1] || 'Today';
  const icon = tdo.list.startsWith('L:') ? '#' : (TD_SMART.find(x => x[0] === tdo.list) || [])[2] || '📅';
  box.innerHTML = `<div class="td-wrap">
    <aside class="td-side" aria-label="To-do lists">
      ${TD_SMART.map(([k, l, ic]) => `<button type="button" class="td-nav ${tdo.list === k ? 'is-on' : ''}" onclick="todoGo('${k}')"><span aria-hidden="true">${ic}</span><span class="flex-1 text-left">${l}</span>
        ${counts[k] ? `<span class="td-count ${k === 'overdue' ? 'is-alert' : ''}">${counts[k]}</span>` : ''}</button>`).join('')}
      <div class="flex items-center justify-between mt-4 mb-1 px-2"><span class="md-k">My lists</span><button type="button" class="text-xs font-semibold text-blue-800 hover:underline" onclick="todoNewList()">＋ New</button></div>
      ${lists.filter(l => l !== 'Inbox').map(l => `<button type="button" class="td-nav ${tdo.list === 'L:' + l ? 'is-on' : ''}" onclick="todoGo(${esc(JSON.stringify('L:' + l))})"><span aria-hidden="true" class="text-slate-400">#</span><span class="flex-1 text-left truncate">${esc(l)}</span>
        ${top.filter(t => todoOpen(t) && t.list_name === l).length ? `<span class="td-count">${top.filter(t => todoOpen(t) && t.list_name === l).length}</span>` : ''}</button>`).join('') || '<p class="px-2 text-xs text-slate-400">Type #name in a to-do to make a list.</p>'}
    </aside>
    <section class="td-main">
      <div class="flex flex-wrap items-center justify-between gap-2 mb-3">
        <h2 class="text-xl font-bold text-slate-900"><span class="mr-1" aria-hidden="true">${icon}</span>${esc(title)} <span class="text-sm font-normal text-slate-500">${tdo.list === 'today' ? esc(fmtDMY(todoToday())) : ''}</span></h2>
        ${tdo.list === 'team' || tdo.list === 'done' ? '' : `<div class="flex flex-wrap items-center gap-2">
          <div class="inline-flex rounded-lg border border-slate-300 overflow-hidden text-xs font-semibold" role="tablist" aria-label="View">
            ${[['list', '☰ List'], ['board', '▦ Board']].map(([k, l]) => `<button type="button" role="tab" aria-selected="${tdo.view === k}" onclick="tdo.view='${k}'; todoSavePrefs(); renderTodoPage()" class="px-3 py-1.5 ${tdo.view === k ? 'bg-blue-900 text-white' : 'bg-white text-slate-700 hover:bg-slate-50'}">${l}</button>`).join('')}</div>
          ${tdo.view === 'list' ? `<select onchange="tdo.sort=this.value; todoSavePrefs(); renderTodoPage()" class="rounded-lg border border-slate-300 px-2 py-1.5 text-xs bg-white" aria-label="Sort">
            ${[['smart', 'Group by date'], ['due', 'Sort by due date'], ['priority', 'Sort by priority'], ['manual', 'Order added']].map(([k, l]) => `<option value="${k}" ${tdo.sort === k ? 'selected' : ''}>${l}</option>`).join('')}</select>
          <label class="text-xs text-slate-600 inline-flex items-center gap-1"><input type="checkbox" ${tdo.showDone ? 'checked' : ''} onchange="tdo.showDone=this.checked; renderTodoPage()"> Show completed</label>` : ''}</div>`}
      </div>
      ${tdo.list === 'team' || tdo.list === 'done' ? '' : todoQuickAddHtml()}
      <div id="td-body">${tdo.list === 'team' ? todoTeamHtml() : tdo.list === 'done' ? todoDoneHtml() : tdo.view === 'board' ? todoBoardHtml() : todoListHtml()}</div>
    </section>
  </div>`;
  todoBindQuickAdd();
  if (tdo.sel) todoRenderDrawer();
}
function todoGo(k) { tdo.list = k; tdo.sel = null; document.getElementById('td-drawer')?.remove(); todoSavePrefs(); renderTodoPage(); }

function todoQuickAddHtml() {
  return `<form id="td-add" class="td-add" onsubmit="event.preventDefault(); todoQuickAdd()">
    <span class="td-plus" aria-hidden="true">＋</span>
    <input id="td-add-input" autocomplete="off" maxlength="300" placeholder="Add a to-do… e.g. Call Ajay tomorrow 5pm !1 #MRCS   (press N to start typing)" aria-label="Add a to-do" class="flex-1 bg-transparent outline-none text-sm">
    <button type="submit" class="px-3 py-1.5 rounded-lg bg-blue-900 hover:bg-blue-800 text-white text-xs font-semibold">Add</button>
  </form>
  <div id="td-add-chips" class="flex flex-wrap gap-1.5 min-h-[22px] mb-2 px-1 text-[11px] text-slate-500"><span>Tips: <b>today</b>, <b>tomorrow</b>, <b>fri</b>, <b>20 Dec</b>, <b>5pm</b>, <b>!1</b>–<b>!4</b> priority, <b>#list</b>, <b>every week</b></span></div>`;
}
function todoBindQuickAdd() {
  const inp = document.getElementById('td-add-input');
  if (!inp) return;
  inp.addEventListener('input', () => {
    const p = todoParse(inp.value), c = document.getElementById('td-add-chips');
    tdo.parsed = p;
    if (!inp.value.trim()) { c.innerHTML = '<span>Tips: <b>today</b>, <b>tomorrow</b>, <b>fri</b>, <b>20 Dec</b>, <b>5pm</b>, <b>!1</b>–<b>!4</b> priority, <b>#list</b>, <b>every week</b></span>'; return; }
    c.innerHTML = p.chips.length ? p.chips.map(x => `<span class="td-chip">${esc(x)}</span>`).join('') : '<span>No date — it goes to the list without a due date.</span>';
  });
}
async function todoQuickAdd() {
  const inp = document.getElementById('td-add-input');
  const raw = (inp.value || '').trim();
  if (!raw) return;
  const p = todoParse(raw);
  if (!p.title) return accToast('Please type what needs doing.', 'err');
  const listDefault = tdo.list.startsWith('L:') ? tdo.list.slice(2) : 'Inbox';
  const row = { owner: currentUser.user_id, title: p.title, list_name: p.list_name || listDefault, priority: p.priority || 4,
    due_date: p.due_date || (tdo.list === 'today' ? todoToday() : null), due_time: p.due_time, recurrence: p.recurrence || 'none', status: 'todo' };
  const { data, error } = await db.from('todos').insert([row]).select('*');
  if (error) return accToast(error.message, 'err');
  (todosCache = todosCache || []).push(...(data || []));
  inp.value = '';
  renderTodoPage();
  document.getElementById('td-add-input')?.focus();
  updateTodoBadge();
}

// ---------- list view ----------
function todoFilter() {
  const top = todoTop(), today = todoToday();
  const base = tdo.list === 'today' ? top.filter(t => t.due_date && t.due_date <= today && (todoOpen(t) || (tdo.showDone && String(t.done_at).slice(0, 10) === today)))
    : tdo.list === 'upcoming' ? top.filter(t => t.due_date && t.due_date > today && (todoOpen(t) || tdo.showDone))
    : tdo.list === 'overdue' ? top.filter(todoIsOverdue)
    : tdo.list === 'inbox' ? top.filter(t => t.list_name === 'Inbox' && (todoOpen(t) || tdo.showDone))
    : top.filter(t => t.list_name === tdo.list.slice(2) && (todoOpen(t) || tdo.showDone));
  const due = t => `${t.due_date || '9999-12-31'} ${t.due_time || '99:99'}`;
  const by = { smart: (a, b) => due(a).localeCompare(due(b)) || a.priority - b.priority || a.sort_order - b.sort_order,
    due: (a, b) => due(a).localeCompare(due(b)) || a.priority - b.priority, priority: (a, b) => a.priority - b.priority || due(a).localeCompare(due(b)),
    manual: (a, b) => a.sort_order - b.sort_order }[tdo.sort] || ((a, b) => 0);
  return base.sort((a, b) => Number(!todoOpen(a)) - Number(!todoOpen(b)) || by(a, b));
}
function todoListHtml() {
  const rows = todoFilter(), today = todoToday();
  if (!rows.length) return todoEmpty();
  if (tdo.sort !== 'smart') return `<ul class="td-ul">${rows.map(todoRow).join('')}</ul>`;
  const groups = [];
  const add = (label, list, cls = '') => { if (list.length) groups.push(`<div class="td-group ${cls}">${label} <span class="text-slate-400 font-normal">${list.length}</span></div><ul class="td-ul">${list.map(todoRow).join('')}</ul>`); };
  if (tdo.list === 'upcoming') {
    for (let i = 1; i <= 7; i++) { const d = addDays(today, i); add(`${todoDueLabel(d)} · ${fmtDMY(d)}`, rows.filter(t => t.due_date === d)); }
    add('Later', rows.filter(t => t.due_date > addDays(today, 7)));
  } else {
    add('Overdue', rows.filter(t => todoOpen(t) && t.due_date && t.due_date < today), 'is-alert');
    add(`Today · ${fmtDMY(today)}`, rows.filter(t => todoOpen(t) && t.due_date === today));
    add('Tomorrow', rows.filter(t => todoOpen(t) && t.due_date === addDays(today, 1)));
    add('Later', rows.filter(t => todoOpen(t) && t.due_date > addDays(today, 1)));
    add('No date', rows.filter(t => todoOpen(t) && !t.due_date));
    add('Completed', rows.filter(t => !todoOpen(t)), 'is-done');
  }
  return groups.join('');
}
function todoEmpty() {
  const msg = { today: ['🌤', 'Nothing due today.', 'Add something above, or enjoy the free time.'], overdue: ['🎉', 'Nothing overdue.', 'You are on top of things.'],
    upcoming: ['🗓', 'Nothing planned for the coming days.', 'Add a to-do with a date, e.g. "Review mock paper fri".'], inbox: ['📥', 'Your inbox is empty.', 'To-dos without a list land here.'] }[tdo.list]
    || ['📝', 'This list is empty.', 'Add the first to-do above.'];
  return `<div class="td-empty"><div class="text-4xl" aria-hidden="true">${msg[0]}</div><p class="font-semibold text-slate-800 mt-2">${msg[1]}</p><p class="text-sm text-slate-500">${msg[2]}</p></div>`;
}
function todoMeta(t, inList) {
  const subs = todoSubs(t.id), dn = subs.filter(s => !todoOpen(s)).length;
  const bits = [];
  if (t.due_date) bits.push(`<span class="${todoIsOverdue(t) ? 'text-red-700 font-semibold' : todoIsToday(t) ? 'text-emerald-700 font-semibold' : 'text-slate-600'}">📅 ${esc(todoDueLabel(t.due_date))}${t.due_time ? ' ' + esc(String(t.due_time).slice(0, 5)) : ''}</span>`);
  if (t.recurrence !== 'none') bits.push(`<span title="${esc(TD_REPEAT[t.recurrence])}">↻ ${esc(TD_REPEAT[t.recurrence].replace('Every ', ''))}</span>`);
  if (subs.length) bits.push(`<span title="Subtasks">☑ ${dn}/${subs.length}</span>`);
  if (t.notes) bits.push('<span title="Has notes">📝</span>');
  if (t.status === 'doing') bits.push('<span class="td-doing">In progress</span>');
  if (!inList || tdo.list !== 'L:' + t.list_name) bits.push(`<span class="td-listchip"># ${esc(t.list_name)}</span>`);
  return bits.join('<span class="text-slate-300">·</span>');
}
function todoCheck(t) {
  return `<button type="button" class="td-check ${todoOpen(t) ? '' : 'is-done'}" style="--pc:${(TD_PRI[t.priority] || TD_PRI[4]).c}" aria-label="${todoOpen(t) ? 'Complete' : 'Reopen'}: ${esc(t.title)}" onclick="event.stopPropagation(); todoToggleDone('${t.id}')">${todoOpen(t) ? '' : '✓'}</button>`;
}
function todoRow(t) {
  return `<li class="td-row ${todoOpen(t) ? '' : 'is-done'} ${tdo.sel === t.id ? 'is-sel' : ''}" onclick="todoOpenDetail('${t.id}')" tabindex="0" onkeydown="if(event.key==='Enter')todoOpenDetail('${t.id}')">
    ${todoCheck(t)}
    <div class="flex-1 min-w-0"><div class="td-title">${esc(t.title)}</div><div class="td-meta">${todoMeta(t, true)}</div></div>
    <div class="td-actions" onclick="event.stopPropagation()">
      ${todoOpen(t) ? `<button type="button" class="tk-btn" title="${t.status === 'doing' ? 'Back to To do' : 'Start (In progress)'}" aria-label="${t.status === 'doing' ? 'Back to To do' : 'Start'}" onclick="todoSetStatus('${t.id}', '${t.status === 'doing' ? 'todo' : 'doing'}')">${t.status === 'doing' ? '⏸' : '▶'}</button>` : ''}
      <button type="button" class="tk-btn is-danger" title="Delete" aria-label="Delete ${esc(t.title)}" onclick="todoDelete('${t.id}')">🗑</button></div></li>`;
}

// ---------- board view ----------
function todoBoardHtml() {
  const all = todoFilterBoard();
  const cols = [['todo', 'To do', '#64748b'], ['doing', 'In progress', '#2563eb'], ['done', 'Done', '#059669']];
  return `<div class="td-board">${cols.map(([k, l, c]) => {
    const list = all.filter(t => t.status === k);
    return `<div class="td-col" data-col="${k}" ondragover="event.preventDefault(); this.classList.add('is-over')" ondragleave="this.classList.remove('is-over')" ondrop="todoDrop(event, '${k}')">
      <div class="td-col-h"><span class="w-2 h-2 rounded-full" style="background:${c}"></span>${l}<span class="td-count">${list.length}</span></div>
      ${list.map(t => `<div class="td-card ${todoOpen(t) ? '' : 'is-done'}" draggable="true" ondragstart="event.dataTransfer.setData('text/plain', '${t.id}')" onclick="todoOpenDetail('${t.id}')" style="border-left-color:${(TD_PRI[t.priority] || TD_PRI[4]).c}">
        <div class="flex gap-2">${todoCheck(t)}<div class="td-title flex-1">${esc(t.title)}</div></div>
        <div class="td-meta mt-1.5">${todoMeta(t, true)}</div>
        <div class="td-card-move" onclick="event.stopPropagation()">${cols.filter(x => x[0] !== k).map(x => `<button type="button" class="text-[11px] text-blue-800 hover:underline" onclick="todoSetStatus('${t.id}', '${x[0]}')">→ ${x[1]}</button>`).join(' ')}</div>
      </div>`).join('') || '<p class="text-xs text-slate-400 text-center py-6">Drop here</p>'}
    </div>`;
  }).join('')}</div>`;
}
function todoFilterBoard() {
  const save = tdo.showDone; tdo.showDone = true;
  const rows = todoFilter().filter(t => todoOpen(t) || String(t.done_at).slice(0, 10) >= addDays(todoToday(), -7));
  tdo.showDone = save;
  return rows;
}
function todoDrop(ev, status) {
  ev.preventDefault();
  ev.currentTarget.classList.remove('is-over');
  const id = ev.dataTransfer.getData('text/plain');
  if (id) todoSetStatus(id, status);
}

// ---------- completed + team tasks ----------
function todoDoneHtml() {
  const rows = todoTop().filter(t => !todoOpen(t)).sort((a, b) => String(b.done_at).localeCompare(String(a.done_at))).slice(0, 200);
  if (!rows.length) return '<div class="td-empty"><div class="text-4xl">✅</div><p class="font-semibold text-slate-800 mt-2">Nothing completed yet.</p></div>';
  const byDay = {};
  rows.forEach(t => { const d = String(t.done_at).slice(0, 10); (byDay[d] = byDay[d] || []).push(t); });
  return Object.entries(byDay).map(([d, list]) => `<div class="td-group">${esc(todoDueLabel(d))} · ${esc(fmtDMY(d))} <span class="text-slate-400 font-normal">${list.length}</span></div>
    <ul class="td-ul">${list.map(todoRow).join('')}</ul>`).join('') + '<p class="text-xs text-slate-500 mt-3">Tick a completed to-do again to reopen it.</p>';
}
function todoTeamHtml() {
  const mine = tkSort((tasksCache || []).filter(t => t.assigned_to === currentUser.user_id && tkOpen(t)));
  return `<p class="text-sm text-slate-600 mb-3">Tasks your team assigned to you (Task Assignments). Update the status here; the person who assigned it sees the change.</p>
    <div class="bg-white rounded-xl border border-slate-200 overflow-hidden">${tkTable(mine, { hideTo: true, empty: 'No open team tasks. 🎉' })}</div>`;
}

// ---------- changes ----------
async function todoUpdate(id, patch, quiet) {
  const t = (todosCache || []).find(x => x.id === id);
  if (!t) return null;
  const before = { ...t };
  Object.assign(t, patch);
  const { data, error } = await db.from('todos').update(patch).eq('id', id).select('*');
  if (error || !data || !data.length) { Object.assign(t, before); if (!quiet) accToast(error ? error.message : 'Could not save.', 'err'); renderTodoPage(); return null; }
  Object.assign(t, data[0]);
  return before;
}
async function todoToggleDone(id) {
  const t = (todosCache || []).find(x => x.id === id);
  if (!t) return;
  const done = todoOpen(t);
  const before = await todoUpdate(id, { status: done ? 'done' : 'todo' });
  if (!before) return;
  if (done && t.recurrence !== 'none' && !t.parent_id) await loadTodos();   // the next repeat was created by the database
  if (!t.parent_id) todoUndoToast(done ? `Completed: ${t.title}` : `Reopened: ${t.title}`, async () => { await todoUpdate(id, { status: before.status }); if (done && t.recurrence !== 'none') await todoRemoveNextRepeat(t); renderTodoPage(); });
  renderTodoPage(); updateTodoBadge();
}
// Undo of a repeating to-do also removes the repeat the database just added.
async function todoRemoveNextRepeat(t) {
  const next = todoTop().filter(x => x.id !== t.id && x.title === t.title && x.recurrence === t.recurrence && todoOpen(x) && Date.now() - new Date(x.created_at).getTime() < 10 * 60000)
    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))[0];
  if (next) { await db.from('todos').delete().eq('id', next.id); await loadTodos(); }
}
async function todoSetStatus(id, status) { if (await todoUpdate(id, { status })) { const t = todosCache.find(x => x.id === id); if (status === 'done' && t.recurrence !== 'none') await loadTodos(); renderTodoPage(); updateTodoBadge(); } }
async function todoDelete(id) {
  const t = (todosCache || []).find(x => x.id === id);
  if (!t) return;
  const subs = todoSubs(id);
  const { error } = await db.from('todos').delete().eq('id', id);
  if (error) return accToast(error.message, 'err');
  todosCache = todosCache.filter(x => x.id !== id && x.parent_id !== id);
  if (tdo.sel === id) { tdo.sel = null; document.getElementById('td-drawer')?.remove(); }
  renderTodoPage(); updateTodoBadge();
  if (!t.parent_id) todoUndoToast(`Deleted: ${t.title}`, async () => {
    const { id: _i, created_at, updated_at, done_at, ...keep } = t;
    const { data } = await db.from('todos').insert([{ ...keep }]).select('*');
    if (data && data[0] && subs.length) await db.from('todos').insert(subs.map(({ id: _s, created_at: c, updated_at: u, done_at: d, ...s }) => ({ ...s, parent_id: data[0].id })));
    await loadTodos(); renderTodoPage();
  });
}
function todoUndoToast(msg, undo) {
  document.getElementById('td-undo')?.remove();
  const el = document.createElement('div');
  el.id = 'td-undo'; el.className = 'td-undo'; el.setAttribute('role', 'status');
  el.innerHTML = `<span class="truncate">${esc(msg)}</span><button type="button">Undo</button>`;
  el.querySelector('button').onclick = async () => { el.remove(); await undo(); };
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 6000);
}
function todoNewList() {
  accDialog({ title: 'New list', ok: 'Create list', body: '<label class="acc-lbl">List name<input name="name" required maxlength="40" class="acc-in" placeholder="e.g. MRCS, Weekly reports, Personal"></label>',
    form: f => (!(f.name || '').trim() ? 'Please type a name.' : '') }).then(v => {
    if (!v) return;
    const n = v.name.trim().replace(/\s+/g, ' ');
    if (!tdo.extra.includes(n)) tdo.extra.push(n);
    tdo.list = 'L:' + n; todoSavePrefs(); renderTodoPage();
  });
}

// ---------- detail panel ----------
function todoOpenDetail(id) { tdo.sel = id; renderTodoPage(); }
function todoCloseDetail() { tdo.sel = null; document.getElementById('td-drawer')?.remove(); renderTodoPage(); }
function todoRenderDrawer() {
  const t = (todosCache || []).find(x => x.id === tdo.sel);
  if (!t) { tdo.sel = null; return; }
  let dr = document.getElementById('td-drawer');
  if (!dr) {
    dr = document.createElement('div'); dr.id = 'td-drawer'; dr.className = 'acc-drawer-wrap';
    dr.innerHTML = '<aside class="acc-drawer is-new td-drawer" role="dialog" aria-modal="true"></aside>';
    dr.addEventListener('click', e => { if (e.target === dr) todoCloseDetail(); });
    document.body.appendChild(dr);
  }
  const subs = todoSubs(t.id), lists = todoLists();
  const aside = dr.querySelector('aside');
  aside.setAttribute('aria-label', `To-do: ${t.title}`);
  const f = (k, v) => `todoField('${t.id}', '${k}', ${v})`;
  aside.innerHTML = `
    <div class="acc-drawer-head"><div class="flex items-start gap-3 flex-1 min-w-0">${todoCheck(t)}
      <textarea rows="2" class="td-edit-title" aria-label="Title" onchange="${f('title', 'this.value')}">${esc(t.title)}</textarea></div>
      <button type="button" onclick="todoCloseDetail()" class="acc-x" aria-label="Close">✕</button></div>
    <div class="acc-drawer-body space-y-4">
      <div class="grid grid-cols-2 gap-3">
        <label class="acc-lbl">Due date<input type="date" class="acc-in" value="${esc(t.due_date || '')}" onchange="${f('due_date', 'this.value || null')}"></label>
        <label class="acc-lbl">Time <span class="font-normal text-slate-400">(optional)</span><input type="time" class="acc-in" value="${esc(String(t.due_time || '').slice(0, 5))}" ${t.due_date ? '' : 'disabled title="Set a date first"'} onchange="${f('due_time', 'this.value || null')}"></label>
        <label class="acc-lbl">List<select class="acc-in bg-white" onchange="${f('list_name', 'this.value')}">${lists.map(l => `<option ${t.list_name === l ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>
        <label class="acc-lbl">Repeat<select class="acc-in bg-white" onchange="${f('recurrence', 'this.value')}">${Object.entries(TD_REPEAT).map(([k, l]) => `<option value="${k}" ${t.recurrence === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
        <div class="acc-lbl col-span-2">Priority<div class="flex gap-1.5 mt-1">${[1, 2, 3, 4].map(p => `<button type="button" onclick="${f('priority', p)}" class="td-pri ${t.priority === p ? 'is-on' : ''}" style="--pc:${TD_PRI[p].c}">⚑ ${TD_PRI[p].l} <span class="font-normal">${TD_PRI[p].name}</span></button>`).join('')}</div></div>
        <div class="acc-lbl col-span-2">Status<div class="flex gap-1.5 mt-1">${[['todo', 'To do'], ['doing', 'In progress'], ['done', 'Done']].map(([k, l]) => `<button type="button" onclick="todoSetStatus('${t.id}', '${k}')" class="td-pri ${t.status === k ? 'is-on' : ''}" style="--pc:#243D6B">${l}</button>`).join('')}</div></div>
      </div>
      <label class="acc-lbl">Notes<textarea rows="4" class="acc-in" placeholder="Details, links, anything useful" onchange="${f('notes', 'this.value')}">${esc(t.notes || '')}</textarea></label>
      ${t.parent_id ? '' : `<div><p class="acc-lbl mb-1">Subtasks <span class="font-normal text-slate-400">${subs.length ? `${subs.filter(s => !todoOpen(s)).length} of ${subs.length} done` : ''}</span></p>
        ${subs.length ? `<div class="h-1.5 rounded-full bg-slate-100 overflow-hidden mb-2"><div class="h-full bg-emerald-500" style="width:${subs.filter(s => !todoOpen(s)).length / subs.length * 100}%"></div></div>` : ''}
        <ul class="space-y-1">${subs.map(s => `<li class="flex items-center gap-2 group">${todoCheck(s)}<span class="flex-1 text-sm ${todoOpen(s) ? 'text-slate-800' : 'line-through text-slate-400'}">${esc(s.title)}</span>
          <button type="button" class="text-xs text-red-700 opacity-60 hover:opacity-100" aria-label="Delete subtask ${esc(s.title)}" onclick="todoDelete('${s.id}')">✕</button></li>`).join('')}</ul>
        <form class="flex gap-2 mt-2" onsubmit="event.preventDefault(); todoAddSub('${t.id}', this.sub.value); this.sub.value=''">
          <input name="sub" maxlength="300" class="acc-in mt-0" placeholder="Add a subtask and press Enter" aria-label="Add a subtask"><button type="submit" class="acc-btn">Add</button></form></div>`}
      <p class="text-[11px] text-slate-400">Added ${esc(accWhen(t.created_at))}${t.done_at ? ` · completed ${esc(accWhen(t.done_at))}` : ''} · only you can see this.</p>
      <div class="flex justify-between pt-2 border-t border-slate-200">
        <button type="button" class="acc-btn is-danger" onclick="todoDelete('${t.id}')">🗑 Delete</button>
        <button type="button" class="acc-btn is-primary" onclick="todoCloseDetail()">Done</button></div>
    </div>`;
}
async function todoField(id, k, v) {
  if (k === 'title' && !String(v || '').trim()) return renderTodoPage();
  if (await todoUpdate(id, { [k]: v })) { renderTodoPage(); updateTodoBadge(); }
}
async function todoAddSub(pid, title) {
  title = String(title || '').trim();
  if (!title) return;
  const p = todosCache.find(x => x.id === pid);
  const { data, error } = await db.from('todos').insert([{ owner: currentUser.user_id, title, parent_id: pid, list_name: p.list_name, priority: 4, recurrence: 'none', status: 'todo' }]).select('*');
  if (error) return accToast(error.message, 'err');
  todosCache.push(...(data || []));
  renderTodoPage();
  setTimeout(() => document.querySelector('#td-drawer input[name=sub]')?.focus(), 0);
}

// Keyboard: N (or Q) starts a new to-do; Esc closes the detail panel.
document.addEventListener('keydown', e => {
  if (typeof activeHomeTab === 'undefined' || activeHomeTab !== 'todo' || document.querySelector('.acc-dialog-wrap')) return;
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName) || document.activeElement?.isContentEditable;
  if (e.key === 'Escape' && tdo.sel) { e.preventDefault(); todoCloseDetail(); return; }
  if (!typing && !e.ctrlKey && !e.metaKey && !e.altKey && (e.key === 'n' || e.key === 'q')) { e.preventDefault(); document.getElementById('td-add-input')?.focus(); }
});

// Bell: one notice for to-dos that are overdue or due today.
(function hookTodoNotifications() {
  if (typeof buildNotifications !== 'function') return;
  const orig = buildNotifications;
  window.buildNotifications = async function () {
    const items = await orig();
    try {
      if (!can('my_todo')) return items;
      if (!todosCache) { todoLoadPrefs(); await loadTodos(); }
      const over = todoTop().filter(todoIsOverdue), today = todoTop().filter(todoIsToday);
      if (over.length || today.length) items.unshift({ key: `todo:${todoToday()}:${over.length}:${today.length}`, sev: over.length ? 'high' : 'med', ico: '📝',
        title: `My To-Do: ${[over.length && `${over.length} overdue`, today.length && `${today.length} due today`].filter(Boolean).join(', ')}`,
        text: [...over, ...today].slice(0, 3).map(t => t.title).join(' · '), when: 'Today', sort: todoToday(),
        open: () => { showView('view-home'); tdo.list = 'today'; switchHomeTab('todo'); } });
    } catch (_) { /* optional */ }
    return items;
  };
})();
