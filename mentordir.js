// ==================== MENTOR DIRECTORY (Mentor Hub) ====================
// Every mentor on one page: totals, status chart, filters, and one row per mentor (a mentor can teach
// several courses / streams; the database keeps one record per stream). Opening a row shows the
// course & stream mapping and the mentor's teaching activity from the session schedule.
// Data comes from the mentors / live_sessions / batches already loaded by the dashboard.

registerModule({ key: 'mentor_directory', name: 'Mentor Directory', category: 'Mentor Hub', description: 'All mentors with contacts, course & stream mapping and teaching activity; Export = CSV download',
  actions: ['view', 'export'], sort: 75, tabs: ['mentordir'] });

const MD_ICO_MAIL = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/></svg>';
const MD_ICO_TEL = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.7a2 2 0 0 1-.5 2.1L8 9.8a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.7.7a2 2 0 0 1 1.7 2z"/></svg>';
const MD_STATUS_ORDER = ['Active', 'Hold', 'Leave', 'Inactive'];
const MD_STATUS_COLOR = { Active: '#10b981', Hold: '#f59e0b', Leave: '#3b82f6', Inactive: '#94a3b8' };
const mdState = { q: '', course: '', stream: '', desig: '', status: '', load: '', sort: 'name', dir: 1, page: 1, per: 25, open: new Set() };
// Weekly workload (moved here from Mentor Occupancy, 18 Dec 2026): hours booked this week vs the mentor's weekly maximum.
const MD_LOADS = [['near', 'Near or over weekly limit (80%+)'], ['over', 'Over weekly limit'], ['free', 'Free this week (0 h)']];
function mdLoadOf(m) {
  const pct = m.hours ? m.weekHrs / m.hours : 0;
  return m.weekHrs > m.hours ? 'over' : pct >= 0.8 ? 'near' : m.weekHrs === 0 ? 'free' : 'ok';
}

const mdTitle = s => String(s || '').trim().replace(/\s+/g, ' ').toLowerCase().replace(/(^|[\s.(–-])\S/g, c => c.toUpperCase());
// One entry per mentor (mentor_code) with all their stream rows.
function mdMentors() {
  const by = new Map();
  allMentorsCache.forEach(r => {
    const k = r.mentor_code || r.id;
    if (!by.has(k)) by.set(k, []);
    by.get(k).push(r);
  });
  return [...by.entries()].map(([code, rows]) => {
    const pairs = rows.map(r => ({ ...extractMentorCourseStream(r), status: r.status || 'Active', designation: r.designation || 'Mentor', row: r }));
    const statuses = rows.map(r => r.status || 'Active');
    const status = statuses.includes('Active') ? 'Active' : statuses.find(s => s === 'Hold' || s === 'Leave') || statuses[0] || 'Inactive';
    const desigs = [...new Set(pairs.map(p => mdTitle(p.designation)))];
    const first = rows.find(r => r.email) || rows[0];
    return {
      code, rows, pairs, status, desigs,
      name: rows[0].name, email: first.email || '', phone: (rows.find(r => r.phone) || {}).phone || '',
      courses: [...new Set(pairs.map(p => p.course))].sort(), ids: new Set(rows.map(r => r.id)),
      hours: Math.max(...rows.map(r => Number(r.weekly_max_hours) || 0)) || 15,
      added: rows.map(r => r.created_at).filter(Boolean).sort()[0] || ''
    };
  }).map(m => {
    // Booked this week (Mon–Sun): live sessions with this mentor (not cancelled, not mentor TBC).
    const [ws, we] = currentWeekRange();
    m.weekHrs = (allSessionsCache || []).filter(s => !isOffSession(s) && !s.is_tbc && (s.mentor_ids || []).some(id => m.ids.has(id))
      && s.session_date >= ws && s.session_date <= we).reduce((n, s) => n + sessionHours(s), 0);
    return m;
  });
}
function mdSessions(m) {
  return allSessionsCache.filter(s => (s.mentor_ids || []).some(id => m.ids.has(id)) && !OFF_STATUSES.includes(s.confirmation_status));
}
const mdBucket = s => (MD_STATUS_ORDER.includes(s) ? s : 'Inactive');

function mdFiltered(all) {
  const q = mdState.q.trim().toLowerCase();
  const list = all.filter(m => {
    if (mdState.status && mdBucket(m.status) !== mdState.status) return false;
    if (mdState.course && !m.pairs.some(p => p.course === mdState.course && (!mdState.stream || p.stream === mdState.stream))) return false;
    if (mdState.desig && !m.desigs.includes(mdState.desig)) return false;
    if (mdState.load === 'near' && !['near', 'over'].includes(mdLoadOf(m))) return false;
    if (mdState.load && mdState.load !== 'near' && mdLoadOf(m) !== mdState.load) return false;
    if (q && ![m.name, m.code, m.email, m.phone, ...m.courses, ...m.pairs.map(p => p.stream)].join(' ').toLowerCase().includes(q)) return false;
    return true;
  });
  const key = { name: m => normName(m.name), code: m => m.code, course: m => m.courses.join(','), desig: m => m.desigs[0] || '', status: m => MD_STATUS_ORDER.indexOf(mdBucket(m.status)), week: m => (m.hours ? m.weekHrs / m.hours : 0) }[mdState.sort];
  return list.sort((a, b) => (key(a) > key(b) ? 1 : key(a) < key(b) ? -1 : 0) * mdState.dir || normName(a.name).localeCompare(normName(b.name)));
}

function renderMentorDirectory() {
  const box = document.getElementById('home-tab-mentordir');
  if (!box) return;
  if (!allMentorsCache.length) { box.innerHTML = '<div class="bg-white rounded-xl border border-slate-200 p-8 text-sm text-slate-500">Loading mentors…</div>'; return; }
  const all = mdMentors();
  const rows = mdFiltered(all);
  const count = s => all.filter(m => mdBucket(m.status) === s).length;
  const courses = [...new Set(all.flatMap(m => m.courses))].sort();
  const streams = mdState.course ? [...new Set(all.flatMap(m => m.pairs.filter(p => p.course === mdState.course).map(p => p.stream)))].sort() : [];
  const desigs = [...new Set(all.flatMap(m => m.desigs))].sort();
  const pages = Math.max(1, Math.ceil(rows.length / mdState.per));
  mdState.page = Math.min(mdState.page, pages);
  const shown = rows.slice((mdState.page - 1) * mdState.per, mdState.page * mdState.per);
  const sel = 'rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white min-w-0';
  const filtersOn = mdState.q || mdState.course || mdState.desig || mdState.status || mdState.load;
  const nOver = all.filter(m => mdBucket(m.status) === 'Active' && mdLoadOf(m) === 'over').length;
  const nNear = all.filter(m => mdBucket(m.status) === 'Active' && mdLoadOf(m) === 'near').length;
  const kpi = (label, v, sub, color, ico, click) => `
    <button type="button" ${click ? `onclick="${click}"` : 'disabled'} class="md-kpi text-left ${click ? 'hover:shadow-md' : ''}">
      <span><span class="md-k">${label}</span><span class="block text-3xl font-bold mt-1" style="color:${color}">${v}</span><span class="block text-xs text-slate-500 mt-1">${sub}</span></span>
      <span class="md-ico" style="background:${color}1a;color:${color}" aria-hidden="true">${ico}</span></button>`;
  box.innerHTML = `
  <div class="space-y-4 md-page">
    <div class="flex flex-wrap items-end justify-between gap-2">
      <div><h2 class="text-xl font-bold text-slate-900">Mentor Directory</h2>
        <p class="text-sm text-slate-500">Every mentor with contacts, the courses and streams they teach, their teaching activity and this week's workload.</p></div>
      ${can('mentors', 'create') && typeof openNewMentor === 'function' ? '<button type="button" onclick="openNewMentor()" class="md-noprint px-3 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-bold">+ Add New Mentor</button>' : ''}
    </div>
    ${nOver || nNear ? `<button type="button" onclick="mdSet({load:'near'})" class="md-noprint w-full text-left rounded-xl border border-amber-300 bg-amber-50 px-4 py-2.5 text-sm text-amber-900 hover:bg-amber-100">
      ⚠ <b>${nOver ? `${nOver} mentor${nOver === 1 ? ' is' : 's are'} over their weekly limit` : ''}${nOver && nNear ? ' · ' : ''}${nNear ? `${nNear} near the limit (80%+)` : ''}</b> this week — <span class="underline">show them</span></button>` : ''}
    <div class="grid grid-cols-2 xl:grid-cols-6 gap-3">
      ${kpi('Total mentors', all.length, filtersOn ? `${rows.length} match the filters` : `${all.reduce((n, m) => n + m.pairs.length, 0)} course/stream assignments`, '#1d4ed8', '👥', `mdSet({status:''})`)}
      ${kpi('Active', count('Active'), 'Teaching now', '#059669', '✓', `mdSet({status:'Active'})`)}
      ${kpi('On hold / leave', count('Hold') + count('Leave'), `${count('Hold')} on hold · ${count('Leave')} on leave`, '#d97706', '⏸', `mdSet({status:'${count('Hold') >= count('Leave') ? 'Hold' : 'Leave'}'})`)}
      ${kpi('Inactive', count('Inactive'), 'Not teaching', '#64748b', '–', `mdSet({status:'Inactive'})`)}
      <div class="md-kpi xl:col-span-2 col-span-2">${mdDonut(all)}</div>
    </div>
    <div class="bg-white rounded-xl border border-slate-200 shadow-sm p-4 space-y-3 md-noprint">
      <div class="flex items-center justify-between gap-2">
        <p class="text-sm font-bold text-slate-900">Search &amp; filter <span class="ml-1 text-xs font-semibold px-2 py-0.5 rounded-full bg-blue-50 text-blue-800">${rows.length} match${rows.length === 1 ? '' : 'es'}</span></p>
        ${filtersOn ? '<button type="button" onclick="mdReset()" class="text-xs font-semibold text-slate-600 hover:text-slate-900">Reset filters</button>' : ''}
      </div>
      <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2">
        <input id="md-q" type="search" value="${esc(mdState.q)}" placeholder="Search name, code, email, phone…" class="${sel}" oninput="mdState.q=this.value; mdState.page=1; mdRenderKeepFocus()" aria-label="Search mentors">
        <select class="${sel}" onchange="mdSet({course:this.value, stream:''})" aria-label="Course"><option value="">All courses (${courses.length})</option>${courses.map(c => `<option ${mdState.course === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>
        <select class="${sel}" onchange="mdSet({stream:this.value})" ${mdState.course ? '' : 'disabled title="Choose a course first"'} aria-label="Stream"><option value="">${mdState.course ? 'All streams' : 'Choose a course first'}</option>${streams.map(c => `<option ${mdState.stream === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>
        <select class="${sel}" onchange="mdSet({desig:this.value})" aria-label="Designation"><option value="">All designations</option>${desigs.map(c => `<option ${mdState.desig === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>
        <select class="${sel}" onchange="mdSet({status:this.value})" aria-label="Status"><option value="">All statuses</option>${MD_STATUS_ORDER.map(c => `<option value="${c}" ${mdState.status === c ? 'selected' : ''}>${esc(mentorStatusLabel(c))}</option>`).join('')}</select>
        <select class="${sel}" onchange="mdSet({load:this.value})" aria-label="This week's workload"><option value="">Any workload this week</option>${MD_LOADS.map(([v, l]) => `<option value="${v}" ${mdState.load === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>
      </div>
    </div>
    <div class="flex flex-wrap items-center justify-between gap-2 md-noprint">
      <div class="flex gap-2">
        ${can('mentor_directory', 'export') ? `<button type="button" onclick="mdDownload()" class="px-3 py-2 rounded-lg border border-blue-200 bg-blue-50 text-blue-800 text-sm font-semibold hover:bg-blue-100">⬇ Download (${rows.length})</button>` : ''}
        <button type="button" onclick="mdPrint()" class="px-3 py-2 rounded-lg border border-slate-300 bg-white text-slate-700 text-sm font-semibold hover:bg-slate-50">🖨 Print</button>
      </div>
      <label class="text-sm text-slate-600 flex items-center gap-2">Rows per page
        <select class="${sel}" onchange="mdSet({per:+this.value})">${[10, 25, 50, 100].map(n => `<option ${mdState.per === n ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
    </div>
    <div class="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
      <div class="overflow-x-auto"><table class="w-full text-sm md-table">
        <thead><tr><th class="w-8"></th>${[['name', 'Mentor'], ['course', 'Courses'], ['desig', 'Designation'], ['status', 'Status']].map(([k, l]) =>
          `<th><button type="button" onclick="mdSort('${k}')" class="inline-flex items-center gap-1 uppercase">${l}<span class="text-slate-400">${mdState.sort === k ? (mdState.dir > 0 ? '▲' : '▼') : ''}</span></button></th>`).join('')}
          <th><button type="button" onclick="mdSort('week')" class="inline-flex items-center gap-1 uppercase" title="Hours booked this week (Mon–Sun) out of the mentor's weekly maximum">This week<span class="text-slate-400">${mdState.sort === 'week' ? (mdState.dir > 0 ? '▲' : '▼') : ''}</span></button></th>
          <th>Next 30 days</th><th>Contacts</th></tr></thead>
        <tbody>${shown.length ? shown.map(mdRow).join('') : '<tr><td colspan="8" class="p-8 text-center text-slate-500">No mentors match these filters.</td></tr>'}</tbody>
      </table></div>
      <div class="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-t border-slate-200 text-sm text-slate-600">
        <span>${rows.length ? `${(mdState.page - 1) * mdState.per + 1}–${Math.min(mdState.page * mdState.per, rows.length)} of ${rows.length}` : '0 mentors'}</span>
        <span class="flex gap-1 md-noprint">
          <button type="button" class="md-pg" ${mdState.page <= 1 ? 'disabled' : ''} onclick="mdSet({page:${mdState.page - 1}}, true)">‹ Prev</button>
          <span class="px-2 py-1">Page ${mdState.page} of ${pages}</span>
          <button type="button" class="md-pg" ${mdState.page >= pages ? 'disabled' : ''} onclick="mdSet({page:${mdState.page + 1}}, true)">Next ›</button></span>
      </div>
    </div>
  </div>`;
}

function mdDonut(all) {
  const data = MD_STATUS_ORDER.map(s => ({ s, n: all.filter(m => mdBucket(m.status) === s).length })).filter(d => d.n);
  const total = all.length || 1, R = 46, C = 2 * Math.PI * R;
  let off = 0;
  const gap = data.length > 1 ? 2 : 0;
  const arcs = data.map(d => {
    const len = Math.max(0, d.n / total * C - gap);
    const a = `<circle class="md-arc ${mdState.status === d.s ? 'is-on' : ''}" cx="60" cy="60" r="${R}" fill="none" stroke="${MD_STATUS_COLOR[d.s]}" stroke-width="14"
      stroke-dasharray="${len} ${C - len}" stroke-dashoffset="${-off}" transform="rotate(-90 60 60)" onclick="mdSet({status: mdState.status === '${d.s}' ? '' : '${d.s}'})">
      <title>${mentorStatusLabel(d.s)}: ${d.n} (${Math.round(d.n / total * 100)}%)</title></circle>`;
    off += d.n / total * C;
    return a;
  }).join('');
  return `<div class="w-full"><p class="md-k mb-2">Status distribution <span class="normal-case font-normal text-slate-400">· click to filter</span></p>
    <div class="flex items-center gap-4">
      <svg viewBox="0 0 120 120" class="shrink-0" style="width:112px;height:112px" role="img" aria-label="Mentor status distribution">${arcs}
        <text x="60" y="58" text-anchor="middle" class="md-donut-n">${all.length}</text><text x="60" y="74" text-anchor="middle" class="md-donut-l">MENTORS</text></svg>
      <div class="grid grid-cols-2 gap-2 flex-1">${data.map(d => `
        <button type="button" onclick="mdSet({status: mdState.status === '${d.s}' ? '' : '${d.s}'})" class="md-leg ${mdState.status === d.s ? 'is-on' : ''}">
          <span class="flex items-center gap-1.5 text-[11px] font-semibold text-slate-500 uppercase"><span class="w-2 h-2 rounded-full" style="background:${MD_STATUS_COLOR[d.s]}"></span>${esc(mentorStatusLabel(d.s))}</span>
          <span class="block text-lg font-bold text-slate-900">${d.n}</span></button>`).join('')}</div>
    </div></div>`;
}

function mdRow(m) {
  const open = mdState.open.has(m.code);
  const today = localDateStr(), in30 = addDays(today, 30);
  const ses = mdSessions(m);
  const next30 = ses.filter(s => s.session_date >= today && s.session_date <= in30).length;
  const tel = String(m.phone || '').replace(/[^0-9+]/g, '');
  return `<tr class="md-row ${open ? 'is-open' : ''}" onclick="mdToggle('${esc(m.code)}')">
      <td class="text-slate-500"><span class="md-chev ${open ? 'is-open' : ''}" aria-hidden="true">›</span></td>
      <td><button type="button" class="text-left" aria-expanded="${open}" onclick="event.stopPropagation(); mdToggle('${esc(m.code)}')">
        <span class="block font-semibold text-blue-900">${esc(m.name)}</span><span class="block text-[11px] font-mono text-slate-500">${esc(m.code)}</span></button></td>
      <td><div class="flex flex-wrap gap-1">${m.courses.slice(0, 3).map(c => `<span class="md-chip">${esc(c)}</span>`).join('')}${m.courses.length > 3 ? `<span class="md-chip is-more" title="${esc(m.courses.slice(3).join(', '))}">+${m.courses.length - 3}</span>` : ''}</div></td>
      <td class="text-slate-700">${esc(m.desigs.join(', '))}</td>
      <td>${mentorStatusChip(m.status)}</td>
      <td>${mdWeekCell(m)}</td>
      <td class="${next30 ? 'font-semibold text-slate-900' : 'text-slate-400'}">${next30 ? `${next30} session${next30 === 1 ? '' : 's'}` : '—'}</td>
      <td onclick="event.stopPropagation()"><div class="flex gap-1.5">
        ${m.email ? `<a class="md-contact" href="mailto:${esc(m.email)}" title="${esc(m.email)}" aria-label="Email ${esc(m.name)}">${MD_ICO_MAIL}</a>` : `<span class="md-contact is-off" title="No email">${MD_ICO_MAIL}</span>`}
        ${tel ? `<a class="md-contact" href="tel:${esc(tel)}" title="${esc(m.phone)}" aria-label="Call ${esc(m.name)}">${MD_ICO_TEL}</a>` : `<span class="md-contact is-off" title="No phone">${MD_ICO_TEL}</span>`}
        ${m.phone && tel.replace('+', '').length >= 10 ? `<a class="md-contact is-wa" href="https://wa.me/${esc(tel.replace('+', ''))}" target="_blank" rel="noopener" title="WhatsApp ${esc(m.phone)}" aria-label="WhatsApp ${esc(m.name)}">W</a>` : ''}
      </div></td></tr>
    ${open ? `<tr class="md-detail"><td colspan="8">${mdDetail(m, ses)}</td></tr>` : ''}`;
}

function mdDetail(m, ses) {
  const today = localDateStr();
  const months = [];
  const d0 = new Date(today + 'T00:00:00');
  for (let i = 5; i >= 0; i--) { const d = new Date(d0.getFullYear(), d0.getMonth() - i, 1); months.push({ key: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`, label: MON3[d.getMonth()] }); }
  months.forEach(mo => { const list = ses.filter(s => String(s.session_date).startsWith(mo.key) && s.session_date <= today); mo.n = list.length; mo.h = list.reduce((t, s) => t + sessionHours(s), 0); });
  const max = Math.max(1, ...months.map(x => x.n));
  const upcoming = ses.filter(s => s.session_date >= today).sort((a, b) => (a.session_date + a.start_time).localeCompare(b.session_date + b.start_time));
  const past30 = ses.filter(s => s.session_date < today && s.session_date >= addDays(today, -30));
  const batches = [...new Set(ses.filter(s => s.session_date >= addDays(today, -90)).map(s => s.batch_id))].map(id => allBatchesCache.find(b => b.id === id)).filter(Boolean);
  const H = 120, W = 600, bw = 46, step = W / months.length;
  const bars = months.map((mo, i) => {
    const h = mo.n ? Math.max(4, mo.n / max * (H - 24)) : 0, x = i * step + (step - bw) / 2, y = H - 18 - h;
    return `<g><title>${mo.label}: ${mo.n} session${mo.n === 1 ? '' : 's'}, ${mo.h.toFixed(1)} h</title>
      <rect x="${i * step}" y="0" width="${step}" height="${H}" fill="transparent"/>
      ${h ? `<path d="M${x},${H - 18} V${y + 4} q0,-4 4,-4 h${bw - 8} q4,0 4,4 V${H - 18} z" fill="#2563eb"/>` : ''}
      ${mo.n ? `<text x="${x + bw / 2}" y="${y - 4}" text-anchor="middle" class="md-bar-v">${mo.n}</text>` : ''}
      <text x="${x + bw / 2}" y="${H - 4}" text-anchor="middle" class="md-bar-l">${mo.label}</text></g>`;
  }).join('');
  return `<div class="grid grid-cols-1 lg:grid-cols-2 gap-4 p-4">
    <div>
      <div class="flex items-center justify-between mb-2"><p class="md-sec">Course &amp; stream mapping</p><span class="text-[11px] font-semibold px-2 py-0.5 rounded bg-slate-100 text-slate-600">${m.pairs.length} assignment${m.pairs.length === 1 ? '' : 's'}</span></div>
      <div class="border border-slate-200 rounded-lg overflow-hidden"><table class="w-full text-xs">
        <thead class="bg-slate-50 text-slate-500 uppercase text-[10px]"><tr><th class="text-left px-3 py-2">#</th><th class="text-left px-3 py-2">Course</th><th class="text-left px-3 py-2">Stream</th><th class="text-left px-3 py-2">Role</th><th class="text-left px-3 py-2">Status</th></tr></thead>
        <tbody>${m.pairs.map((p, i) => `<tr class="border-t border-slate-100"><td class="px-3 py-2 text-slate-400">${i + 1}</td><td class="px-3 py-2"><span class="md-chip">${esc(p.course)}</span></td>
          <td class="px-3 py-2"><span class="md-chip is-stream">${esc(p.stream)}</span></td><td class="px-3 py-2 text-slate-700">${esc(mdTitle(p.designation))}</td><td class="px-3 py-2">${mentorStatusChip(p.status)}</td></tr>`).join('')}</tbody></table></div>
      <dl class="grid grid-cols-2 gap-x-4 gap-y-1 text-xs mt-3">
        <dt class="text-slate-500">Email</dt><dd class="text-slate-800 break-all">${m.email ? `<a class="text-blue-800 hover:underline" href="mailto:${esc(m.email)}">${esc(m.email)}</a>` : '—'}</dd>
        <dt class="text-slate-500">Phone</dt><dd class="text-slate-800">${m.phone ? `<a class="text-blue-800 hover:underline" href="tel:${esc(String(m.phone).replace(/[^0-9+]/g, ''))}">${esc(m.phone)}</a>` : '—'}</dd>
        <dt class="text-slate-500">Weekly limit</dt><dd class="text-slate-800">${m.hours} h</dd>
        <dt class="text-slate-500">Added to the app</dt><dd class="text-slate-800">${m.added ? esc(fmtDMY(String(m.added).slice(0, 10))) : '—'}</dd>
      </dl>
      ${can('mentors', 'view') ? `<button type="button" onclick="openMentorProfile('${esc(m.code)}')" class="mt-3 px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50">${can('mentors', 'edit') ? '✎ Edit mentor' : 'Open mentor profile'}</button>` : ''}
    </div>
    <div>
      <div class="flex items-center justify-between mb-2"><p class="md-sec">Sessions taught · last 6 months</p>
        <span class="text-[11px] text-slate-500">Last 30 days: <b class="text-slate-800">${past30.length}</b> session${past30.length === 1 ? '' : 's'}, <b class="text-slate-800">${past30.reduce((t, s) => t + sessionHours(s), 0).toFixed(1)} h</b></span></div>
      <div class="border border-slate-200 rounded-lg p-3"><svg viewBox="0 0 ${W} ${H}" class="w-full" style="height:auto;max-height:150px" role="img" aria-label="Sessions per month, last 6 months">
        <line x1="0" x2="${W}" y1="${H - 18}" y2="${H - 18}" stroke="#e2e8f0"/>${bars}</svg>
        ${months.every(x => !x.n) ? '<p class="text-xs text-slate-500 text-center -mt-16 mb-10">No sessions in the schedule for these months.</p>' : ''}</div>
      <p class="md-sec mt-3 mb-1.5">Next sessions</p>
      ${upcoming.length ? `<ul class="space-y-1 text-xs">${upcoming.slice(0, 4).map(s => { const b = allBatchesCache.find(x => x.id === s.batch_id) || {};
        return `<li class="flex flex-wrap gap-x-2"><b class="text-slate-800">${esc(fmtDMY(s.session_date))} ${esc(String(s.start_time).slice(0, 5))} ${esc(s.timezone || '')}</b>
          <span class="text-slate-600">${esc(s.session_no || '')} — ${esc(s.session_name || '')}</span>
          <button type="button" class="font-mono text-blue-800 hover:underline" onclick="openBatchWorkspace('${esc(s.batch_id)}')">${esc(b.batch_code || '')}</button></li>`; }).join('')}
        ${upcoming.length > 4 ? `<li class="text-slate-500">+${upcoming.length - 4} more</li>` : ''}</ul>` : '<p class="text-xs text-slate-500">No upcoming sessions.</p>'}
      ${batches.length ? `<p class="text-[11px] text-slate-500 mt-2">Batches in the last 90 days and ahead: ${batches.map(b => esc(b.batch_code)).join(', ')}</p>` : ''}
    </div></div>`;
}

function mdSet(patch, keepPage) {
  Object.assign(mdState, patch);
  if (!keepPage && !('page' in patch)) mdState.page = 1;
  renderMentorDirectory();
}
function mdReset() { Object.assign(mdState, { q: '', course: '', stream: '', desig: '', status: '', load: '', page: 1 }); renderMentorDirectory(); }
// "6 / 15 h" with a small bar: red over the limit, amber at 80%+.
function mdWeekCell(m) {
  const fmtH = h => (Math.round(h * 10) / 10).toString().replace(/\.0$/, '');
  const pct = m.hours ? Math.min(100, Math.round(m.weekHrs / m.hours * 100)) : 0;
  const ld = mdLoadOf(m), col = ld === 'over' ? '#dc2626' : ld === 'near' ? '#d97706' : '#059669';
  return `<div class="min-w-[86px]" title="${fmtH(m.weekHrs)} of ${fmtH(m.hours)} hours booked this week · ${fmtH(Math.max(0, m.hours - m.weekHrs))} h free">
    <span class="text-xs font-semibold ${ld === 'over' ? 'text-red-700' : ld === 'near' ? 'text-amber-800' : 'text-slate-700'}">${fmtH(m.weekHrs)} / ${fmtH(m.hours)} h</span>
    <div class="h-1.5 mt-1 rounded-full bg-slate-100 overflow-hidden"><div class="h-full rounded-full" style="width:${pct}%;background:${col}"></div></div></div>`;
}
function mdSort(k) { if (mdState.sort === k) mdState.dir *= -1; else { mdState.sort = k; mdState.dir = 1; } renderMentorDirectory(); }
function mdToggle(code) { if (mdState.open.has(code)) mdState.open.delete(code); else mdState.open.add(code); renderMentorDirectory(); }
let __mdT = null;
function mdRenderKeepFocus() {
  clearTimeout(__mdT);
  __mdT = setTimeout(() => {
    const el = document.getElementById('md-q'), pos = el ? el.selectionStart : null;
    renderMentorDirectory();
    const n = document.getElementById('md-q');
    if (n) { n.focus(); if (pos !== null) n.setSelectionRange(pos, pos); }
  }, 150);
}
function mdDownload() {
  if (!can('mentor_directory', 'export')) return;
  const rows = mdFiltered(mdMentors());
  const out = [['Mentor code', 'Name', 'Course', 'Stream', 'Role in stream', 'Stream status', 'Overall status', 'Email', 'Phone', 'Weekly limit (h)']];
  rows.forEach(m => m.pairs.forEach(p => out.push([m.code, m.name, p.course, p.stream, mdTitle(p.designation), mentorStatusLabel(p.status), mentorStatusLabel(m.status), m.email, m.phone, m.hours])));
  downloadCsv(`mentor-directory_${localDateStr()}.csv`, out);
}
function mdPrint() {
  document.body.classList.add('md-printing');
  const done = () => { document.body.classList.remove('md-printing'); window.removeEventListener('afterprint', done); };
  window.addEventListener('afterprint', done);
  window.print();
  setTimeout(done, 1500);
}
