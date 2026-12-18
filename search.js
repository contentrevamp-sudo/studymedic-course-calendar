// ---------------------------------------------------------------------------
// Universal search: one box that finds batches, sessions, mentors, key dates
// and app pages. Opens from the 🔍 button in the header, Ctrl+K (⌘K) or "/".
// Uses the data app.js and modules.js already keep in memory; nothing new is
// stored. Results open the batch (and highlight the session), the mentor
// profile, or the page.
// ---------------------------------------------------------------------------

const SRCH_LIMIT = { page: 4, batch: 6, session: 8, mentor: 6, keydate: 5 };
const SRCH_GROUPS = [
  ['page', 'Pages & actions'], ['batch', 'Batches'], ['session', 'Sessions'],
  ['mentor', 'Mentors'], ['keydate', 'Key dates']
];
const SRCH_MON = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const SRCH_DAY = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

let srch = { open: false, q: '', items: [], flat: [], sel: 0, expanded: new Set(), timer: null };

// ---- helpers -------------------------------------------------------------
const srchNorm = s => String(s ?? '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
  .replace(/[–—_/\\|,;:()[\]{}"'`]+/g, ' ').replace(/\bdr\.?\s*/g, 'dr ').replace(/\s+/g, ' ').trim();

// Every way someone might type a date: 2026-12-12, 12 dec 2026, 12-dec-26, december, saturday …
function srchDateWords(iso) {
  if (!iso) return '';
  const [y, m, d] = String(iso).slice(0, 10).split('-').map(Number);
  if (!y || !m || !d) return '';
  const mon = SRCH_MON[m - 1], dd = String(d).padStart(2, '0'), yy = String(y).slice(2);
  const wd = SRCH_DAY[new Date(y, m - 1, d).getDay()];
  return [' ' + iso, `${d} ${mon} ${y}`, `${dd} ${mon} ${y}`, `${d}-${mon}-${y}`, `${dd}-${mon}-${y}`, `${dd}-${mon}-${yy}`, `${mon} ${d} `,
    `${d}/${m}/${y}`, `${dd}/${String(m).padStart(2, '0')}/${y}`, MONTHS[m - 1], `${mon} ${y}`, wd].join(' ').toLowerCase();
}
const srchNice = iso => {
  if (!iso) return '';
  const [y, m, d] = String(iso).split('-').map(Number);
  return `${String(d).padStart(2, '0')}-${SRCH_MON[m - 1][0].toUpperCase()}${SRCH_MON[m - 1].slice(1)}-${y}`;
};
function srchHighlight(text, terms) {
  let out = esc(text);
  terms.map(t => t.trim()).filter(t => t.length > 1).sort((a, b) => b.length - a.length).forEach(t => {
    const re = new RegExp(`(${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'ig');
    out = out.replace(/(<[^>]*>)|([^<]+)/g, (m, tag, txt) => tag || txt.replace(re, '<mark class="srch-mark">$1</mark>'));
  });
  return out;
}
const srchStaffName = id => {
  if (!id) return '';
  const s = (typeof staffCache !== 'undefined' ? staffCache : []).find(x => x.user_id === id);
  return s ? s.full_name : id;
};
const srchMentorName = id => (allMentorsCache.find(m => m.id === id) || {}).name || '';

// ---- the index (rebuilt each time the box opens, so it is always current) ---
function srchBuildIndex() {
  const items = [];
  const go = (tab) => () => { showView('view-home'); switchHomeTab(tab); };
  [
    ['Course Batches', 'batches dashboard list running upcoming completed dropped', go('batches'), canOpenTab('batches')],
    ['Mentor Directory', 'mentor directory contacts email phone list doctors faculty occupancy availability workload hours', go('mentordir'), canOpenTab('mentordir')],
    ['My To-Do', 'my todo to-do list personal tasks checklist', go('todo'), canOpenTab('todo')],
    ['Team Directory', 'team directory staff members contacts roster', go('teamdir'), canOpenTab('teamdir')],
    ['Task Assignments', 'tasks todo assigned work', go('tasks'), canOpenTab('tasks')],
    ['+ Assign a task', 'assign new task', () => openTaskDialog(), can('tasks', 'create')],
    ['Today', 'today sessions schedule', go('today'), canOpenTab('today')],
    ['Calendar', 'calendar month week', go('calendar'), canOpenTab('calendar')],
    ['Mentor Report', 'report mentor hours workload', go('report'), canOpenTab('report')],
    ['Owners & Key Dates', 'streams owners key dates', go('streams'), canOpenTab('streams')],
    ['Schedule Sent', 'schedule sent resend document', go('sent'), canOpenTab('sent')],
    ['Management Reports', 'management reports analytics excel pdf', go('mgmt'), canOpenTab('mgmt')],
    ['Activity Log', 'activity log history audit changes', go('activity'), canOpenTab('activity')],
    ['Subscriptions & Renewals', 'subscriptions renewals ai tools claude chatgpt google invoices billing cards credentials', go('subs'), canOpenTab('subs')],
    ...Object.entries(typeof PLANNED_PAGES !== 'undefined' ? PLANNED_PAGES : {}).map(([k, p]) => [p.title, p.group + ' coming soon', go(k), canOpenTab(k)]),
    ['+ Create New Batch', 'create new batch add', () => openNewBatchView(), can('batches', 'create')],
    ['+ Add Mentor', 'add new mentor', () => openNewMentor(), can('mentors', 'create')],
    ['Manage Users', 'users staff accounts passwords roles permissions access audit', go('access'), isSuperAdmin()],
    ['Switch dark / light mode', 'dark light theme mode', () => toggleTheme(), true],
  ].forEach(([label, words, run, ok]) => ok && items.push({ type: 'page', title: label, sub: 'Open', hay: srchNorm(label + ' ' + words), run }));

  const batchById = new Map(allBatchesCache.map(b => [b.id, b]));
  allBatchesCache.forEach(b => {
    const stage = typeof batchStage === 'function' ? batchStage(b) : (b.course_status || '');
    const co = srchStaffName(b.coordinator_id), tl = srchStaffName(b.team_lead_id);
    items.push({
      type: 'batch', id: b.id, stage, title: `${b.batch_code || ''} · ${b.batch_name}`,
      sub: [`${b.course_name} / ${b.stream_name}`, stage, b.start_date ? `${srchNice(b.start_date)} – ${srchNice(b.end_date)}` : '', co && `Coord: ${co}`, tl && `TL: ${tl}`].filter(Boolean).join(' · '),
      hay: srchNorm([b.batch_code, b.legacy_code, b.batch_name, b.course_name, b.stream_name, b.duration, b.intake_month, b.intake_year, stage,
        b.coordinator_id, b.team_lead_id, co, tl].join(' ')),
      key: srchNorm(b.batch_code), run: () => openBatchWorkspace(b.id)
    });
  });

  const today = localDateStr();
  allSessionsCache.forEach(s => {
    const b = batchById.get(s.batch_id) || {};
    const mentors = s.is_tbc ? 'Mentor TBC' : (s.mentor_ids || []).map(srchMentorName).filter(Boolean).join(', ');
    items.push({
      type: 'session', id: s.id, batchId: s.batch_id, date: s.session_date, past: s.session_date < today,
      status: s.confirmation_status,
      title: `${s.session_no || 'Session'} — ${s.session_name || ''}`,
      sub: [`${srchNice(s.session_date)} ${String(s.start_time || '').slice(0, 5)} ${s.timezone || ''}`, b.batch_code || b.batch_name, mentors, s.confirmation_status].filter(Boolean).join(' · '),
      hay: srchNorm([s.session_no, s.session_name, mentors, s.confirmation_status, s.remarks, b.batch_code, b.batch_name, b.course_name, b.stream_name].join(' ')) + ' ' + srchDateWords(s.session_date),
      run: () => srchOpenSession(s.batch_id, s.id)
    });
  });

  const byCode = new Map();
  allMentorsCache.forEach(m => {
    const k = m.mentor_code || m.id;
    const e = byCode.get(k) || { m, streams: new Set(), active: false };
    (m.courses || []).forEach(c => String(c).includes(' :: ') && e.streams.add(String(c).split(' :: ')[1]));
    e.active = e.active || m.status === 'Active' || m.is_active;
    byCode.set(k, e);
  });
  byCode.forEach(({ m, streams, active }, code) => {
    const list = [...streams];
    items.push({
      type: 'mentor', id: code, inactive: !active, title: `${m.name}${m.mentor_code ? ' (' + m.mentor_code + ')' : ''}`,
      sub: [m.designation, active ? '' : (m.status || 'Inactive'), list.slice(0, 4).join(', ') + (list.length > 4 ? ` +${list.length - 4} more` : '')].filter(Boolean).join(' · '),
      hay: srchNorm([m.name, m.mentor_code, m.designation, m.specialty, m.email, m.phone, m.status, list.join(' ')].join(' ')),
      key: srchNorm(m.mentor_code), run: () => openMentorProfile(code)
    });
  });

  (typeof keyDatesCache !== 'undefined' ? keyDatesCache : []).forEach(k => {
    const b = k.batch_id ? batchById.get(k.batch_id) : null;
    const where = b ? (b.batch_code || b.batch_name) : `${k.course} / ${k.stream} (all batches)`;
    items.push({
      type: 'keydate', id: k.id, date: k.event_date, past: (k.end_date || k.event_date) < today,
      title: k.label, sub: `${srchNice(k.event_date)}${k.end_date ? ' – ' + srchNice(k.end_date) : ''} · ${where}`,
      hay: srchNorm([k.label, k.notes, k.course, k.stream, b && b.batch_code, b && b.batch_name].join(' ')) + ' ' + srchDateWords(k.event_date),
      run: () => b ? openBatchKeyDates(b.id) : (showView('view-home'), switchHomeTab('streams'))
    });
  });
  srch.items = items;
}

// ---- matching & ranking ----------------------------------------------------
// Words are matched one by one, except a day + month ("12 dec", "dec 12", "12 december") which is kept
// together so it only finds that date, not every December date with a 12 in it.
function srchTerms(q) {
  const words = q ? q.split(' ') : [];
  const mon = w => { const i = SRCH_MON.indexOf(w.slice(0, 3)); return w.length >= 3 && i >= 0 && MONTHS[i].toLowerCase().startsWith(w) ? SRCH_MON[i] : null; };
  const out = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i], n = words[i + 1];
    if (/^\d{1,2}$/.test(w) && n && mon(n)) { out.push(` ${Number(w)} ${mon(n)}`); i++; continue; }
    if (mon(w) && n && /^\d{1,2}$/.test(n)) { out.push(` ${mon(w)} ${Number(n)} `); i++; continue; }
    out.push(w);
  }
  return out;
}

function srchRun() {
  const q = srchNorm(srch.q);
  const terms = srchTerms(q);
  const groups = {};
  SRCH_GROUPS.forEach(([t]) => groups[t] = []);
  if (terms.length) {
    srch.items.forEach(it => {
      if (!terms.every(t => it.hay.includes(t))) return;
      let score = 0;
      const title = srchNorm(it.title);
      if (it.key && it.key === q) score += 100;
      if (title.startsWith(q)) score += 40; else if (title.includes(q)) score += 25;
      terms.forEach(t => { if (new RegExp(`(^| )${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(title)) score += 6; });
      if (it.type === 'session' || it.type === 'keydate') score += it.past ? 0 : 10;   // upcoming first
      if (it.type === 'mentor' && it.inactive) score -= 5;
      if (it.type === 'batch' && ['Dropped', 'Completed'].includes(it.stage)) score -= 5;
      groups[it.type].push({ it, score });
    });
    Object.values(groups).forEach(g => g.sort((a, b) => b.score - a.score ||
      (a.it.date && b.it.date ? (a.it.past === b.it.past ? (a.it.past ? b.it.date.localeCompare(a.it.date) : a.it.date.localeCompare(b.it.date)) : 0) : 0)));
  }
  return { groups, terms };
}

// ---- drawing ---------------------------------------------------------------
const SRCH_ICON = { page: '➜', batch: '📚', session: '🗓', mentor: '👩‍⚕️', keydate: '📌' };
function srchDraw() {
  const box = document.getElementById('srch-results');
  if (!box) return;
  const { groups, terms } = srchRun();
  srch.flat = [];
  if (!terms.length) {
    box.innerHTML = `<div class="srch-empty">
      <p class="font-semibold mb-1">Search everything in one place</p>
      <p>Batch ID or name, course, stream, session topic, mentor name or code, coordinator, a date (e.g. <b>12 dec</b>), a status (e.g. <b>postponed</b>) or a page name.</p>
      <p class="mt-2">Tip: press <kbd>Ctrl</kbd> + <kbd>K</kbd> or <kbd>/</kbd> to open search from anywhere.</p></div>`;
    srchCount(0); return;
  }
  let html = '', total = 0;
  SRCH_GROUPS.forEach(([type, label]) => {
    const list = groups[type];
    if (!list.length) return;
    total += list.length;
    const shown = srch.expanded.has(type) ? list : list.slice(0, SRCH_LIMIT[type]);
    html += `<div class="srch-group"><div class="srch-ghead"><span>${label}</span><span>${list.length}</span></div>`;
    shown.forEach(({ it }) => {
      const i = srch.flat.push(it) - 1;
      const pill = it.type === 'session' ? `<span class="srch-pill srch-st-${srchNorm(it.status).replace(/ /g, '-')}">${esc(it.status || '')}</span>`
        : it.type === 'batch' ? `<span class="srch-pill srch-stage-${srchNorm(it.stage)}">${esc(it.stage)}</span>`
        : it.type === 'mentor' && it.inactive ? `<span class="srch-pill srch-st-cancelled">Not active</span>` : '';
      html += `<button type="button" class="srch-item" data-i="${i}" onmousemove="srchHover(${i})" onclick="srchChoose(${i})">
        <span class="srch-ico" aria-hidden="true">${SRCH_ICON[it.type]}</span>
        <span class="srch-txt"><span class="srch-title">${srchHighlight(it.title, terms)}</span>
        <span class="srch-sub">${srchHighlight(it.sub, terms)}</span></span>${pill}</button>`;
    });
    if (list.length > shown.length) html += `<button type="button" class="srch-more" onclick="srchExpand('${type}')">Show all ${list.length} ${label.toLowerCase()}</button>`;
    html += '</div>';
  });
  box.innerHTML = html || `<div class="srch-empty"><p class="font-semibold">No matches for “${esc(srch.q)}”</p><p>Check the spelling, or try fewer words, a Batch ID (SM-MRCOG-P2-2701-01), a mentor code (MNT-007) or a date like 12 dec.</p></div>`;
  srch.sel = Math.min(srch.sel, Math.max(0, srch.flat.length - 1));
  srchMark();
  srchCount(total);
}
function srchCount(n) {
  const el = document.getElementById('srch-count');
  if (el) el.textContent = srch.q.trim() ? `${n} result${n === 1 ? '' : 's'}` : '';
}
function srchMark() {
  document.querySelectorAll('#srch-results .srch-item').forEach(el => el.classList.toggle('is-sel', Number(el.dataset.i) === srch.sel));
  const cur = document.querySelector(`#srch-results .srch-item[data-i="${srch.sel}"]`);
  if (cur) cur.scrollIntoView({ block: 'nearest' });
}
function srchHover(i) { if (srch.sel !== i) { srch.sel = i; srchMark(); } }
function srchExpand(type) { srch.expanded.add(type); srchDraw(); document.getElementById('srch-input').focus(); }

// ---- open / close / choose -------------------------------------------------
async function openSearch() {
  if (!currentUser) return;
  if (typeof closeNotifications === 'function') closeNotifications();
  if (typeof closeMobileMenu === 'function') closeMobileMenu();
  const ov = document.getElementById('srch-overlay');
  ov.classList.remove('hidden');
  document.body.classList.add('srch-lock');
  srch.open = true; srch.sel = 0; srch.expanded = new Set();
  const input = document.getElementById('srch-input');
  input.value = srch.q;
  input.focus(); input.select();
  srchBuildIndex();
  srchDraw();
  // Key dates and staff names come from the shared extra data; load them if they aren't in yet.
  if (typeof loadExtraData === 'function' && (!keyDatesCache.length || !staffCache.length)) {
    await loadExtraData();
    if (srch.open) { srchBuildIndex(); srchDraw(); }
  }
}
function closeSearch() {
  document.getElementById('srch-overlay').classList.add('hidden');
  document.body.classList.remove('srch-lock');
  srch.open = false;
}
function srchChoose(i) {
  const it = srch.flat[i];
  if (!it) return;
  closeSearch();
  it.run();
}
async function srchOpenSession(batchId, sessionId) {
  await openBatchWorkspace(batchId);
  setTimeout(() => {
    const row = document.querySelector(`#ws-sessions-tbody tr[data-sid="${sessionId}"]`);
    if (!row) return;
    row.scrollIntoView({ behavior: 'smooth', block: 'center' });
    row.classList.add('srch-flash');
    setTimeout(() => row.classList.remove('srch-flash'), 2600);
  }, 150);
}
function srchInput(v) {
  srch.q = v; srch.sel = 0; srch.expanded = new Set();
  clearTimeout(srch.timer);
  srch.timer = setTimeout(srchDraw, 90);
}
function srchKey(e) {
  if (e.key === 'ArrowDown') { e.preventDefault(); if (srch.flat.length) { srch.sel = (srch.sel + 1) % srch.flat.length; srchMark(); } }
  else if (e.key === 'ArrowUp') { e.preventDefault(); if (srch.flat.length) { srch.sel = (srch.sel - 1 + srch.flat.length) % srch.flat.length; srchMark(); } }
  else if (e.key === 'Enter') { e.preventDefault(); clearTimeout(srch.timer); srchDraw(); srchChoose(srch.sel); }
  else if (e.key === 'Escape') { e.preventDefault(); closeSearch(); }
}
document.addEventListener('keydown', e => {
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    srch.open ? closeSearch() : openSearch();
  } else if (e.key === '/' && !typing && !srch.open) {
    e.preventDefault(); openSearch();
  } else if (e.key === 'Escape' && srch.open) {
    closeSearch();
  }
});
