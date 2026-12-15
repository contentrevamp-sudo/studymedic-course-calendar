// StudyMEDIC Course Calendar — Management Reports & Analytics
// For SuperAdmins and Team Leads. Everything is worked out from data the app already loads
// (batches, sessions, mentors, staff, stream owners, key dates); the change-history figures in
// Operations Efficiency come from the Activity Log, which only SuperAdmins can read.
//
// Six reports share one filter bar (period, course, stream, coordinator, team lead, batch stage):
//   1. Executive Summary   2. Course Execution   3. Session Register
//   4. Mentor Allocation   5. Team Workload      6. Operations Efficiency
// Downloads: CSV (the report on screen), Excel (every report, one sheet each, plus the filters used),
// and Print / PDF (the browser's print dialog → "Save as PDF").

const RPT_LIST = [
  { key: 'summary',  label: 'Executive Summary',     icon: '📊' },
  { key: 'courses',  label: 'Course Execution',      icon: '🎓' },
  { key: 'register', label: 'Session Register',      icon: '🗓️' },
  { key: 'mentors',  label: 'Mentor Allocation',     icon: '👩‍⚕️' },
  { key: 'team',     label: 'Team Workload',         icon: '👥' },
  { key: 'ops',      label: 'Operations Efficiency', icon: '⚙️' }
];
const RPT_PRESETS = [
  ['this_month', 'This month'], ['last_month', 'Last month'], ['this_week', 'This week'], ['last_week', 'Last week'],
  ['next_30', 'Next 30 days'], ['last_30', 'Last 30 days'], ['this_quarter', 'This quarter'], ['last_quarter', 'Last quarter'],
  ['this_year', 'This year'], ['custom', 'Custom dates…']
];
// Session outcome buckets (in this order everywhere). Colours: fixed status palette — never used alone.
const RPT_BUCKETS = [
  { key: 'conducted', label: 'Conducted',             color: '#0aac23' },
  { key: 'confirmed', label: 'Confirmed (upcoming)',  color: '#2370cd' },
  { key: 'pending',   label: 'Awaiting confirmation', color: '#fbb315' },
  { key: 'tbc',       label: 'Mentor TBC',            color: '#f18a59' },
  { key: 'postponed', label: 'Postponed',             color: '#8a6d3b' },
  { key: 'notdone',   label: 'Not done',              color: '#9b59b6' },
  { key: 'cancelled', label: 'Cancelled',             color: '#dc3c3d' }
];
const rptState = { report: 'summary', preset: 'this_month', from: '', to: '', course: 'ALL', stream: 'ALL', coord: 'ALL', tl: 'ALL', stage: 'ALL',
                   showIdle: true, regLimit: 300, log: null, logKey: '' };

registerModule({ key: 'reports', name: 'Management Reports', category: 'Reports & Key Details', description: 'Management reports and downloads', actions: ['view', 'export'], sort: 120, tabs: ['mgmt'] });
const canSeeReports = () => can('reports');

// ---------- dates ----------
const rIso = d => localDateStr(d);
const rDate = s => new Date(s + 'T00:00:00');
function rWeekStart(s) { const d = rDate(s); return addDays(s, -((d.getDay() + 6) % 7)); }
function rPresetRange(p) {
  const today = localDateStr(), t = rDate(today), y = t.getFullYear(), m = t.getMonth(), q = Math.floor(m / 3);
  switch (p) {
    case 'this_week': { const s = rWeekStart(today); return [s, addDays(s, 6)]; }
    case 'last_week': { const s = addDays(rWeekStart(today), -7); return [s, addDays(s, 6)]; }
    case 'last_month': return [rIso(new Date(y, m - 1, 1)), rIso(new Date(y, m, 0))];
    case 'next_30': return [today, addDays(today, 29)];
    case 'last_30': return [addDays(today, -29), today];
    case 'this_quarter': return [rIso(new Date(y, q * 3, 1)), rIso(new Date(y, q * 3 + 3, 0))];
    case 'last_quarter': return [rIso(new Date(y, q * 3 - 3, 1)), rIso(new Date(y, q * 3, 0))];
    case 'this_year': return [`${y}-01-01`, `${y}-12-31`];
    default: return [rIso(new Date(y, m, 1)), rIso(new Date(y, m + 1, 0))];
  }
}
function rRange() {
  if (rptState.preset !== 'custom' || !rptState.from || !rptState.to) {
    const [f, t] = rPresetRange(rptState.preset === 'custom' ? 'this_month' : rptState.preset);
    if (rptState.preset !== 'custom') { rptState.from = f; rptState.to = t; }
    return [rptState.from || f, rptState.to || t];
  }
  return rptState.from <= rptState.to ? [rptState.from, rptState.to] : [rptState.to, rptState.from];
}
const rDays = (a, b) => Math.round((rDate(b) - rDate(a)) / 86400000) + 1;
const rNice = s => s ? shortDate(s) : '—';

// ---------- data helpers ----------
const rBatch = id => allBatchesCache.find(b => b.id === id);
const rMentor = id => allMentorsCache.find(m => m.id === id);
const rStaffName = id => { if (!id) return '—'; const u = (staffCache || []).find(x => x.user_id === id); return u ? `${u.full_name} (${id})` : id; };
const rPct = (a, b) => b ? Math.round((a / b) * 100) : null;
const rPctTxt = v => v === null || v === undefined ? '—' : `${v}%`;
// sessionUtcRange() returns minutes since 1 Jan 1970 (UTC).
const rHours = s => { const [a, b] = sessionUtcRange(s.session_date, s.start_time, s.end_time, s.timezone); return Math.max(0, (b - a) / 60); };
const rH = h => Math.round(h * 10) / 10;
function rSessionEnded(s) { return sessionUtcRange(s.session_date, s.start_time, s.end_time, s.timezone)[1] * 60000 <= Date.now(); }
function rBucket(s) {
  if (s.confirmation_status === 'Cancelled') return 'cancelled';
  if (s.confirmation_status === 'Postponed') return 'postponed';
  if (s.confirmation_status === 'Not done') return 'notdone';
  if (s.is_tbc || !(s.mentor_ids || []).length) return 'tbc';
  if (s.confirmation_status === 'Confirmed') return rSessionEnded(s) ? 'conducted' : 'confirmed';
  return 'pending';
}
const rBucketLabel = k => (RPT_BUCKETS.find(b => b.key === k) || {}).label || k;
const rMentorNames = s => s.is_tbc ? 'TBC' : ((s.mentor_ids || []).map(id => (rMentor(id) || {}).name || 'removed mentor').join(', ') || 'Unassigned');
const rCountBuckets = list => { const c = Object.fromEntries(RPT_BUCKETS.map(b => [b.key, 0])); list.forEach(s => c[rBucket(s)]++); return c; };

// Batches and sessions after the filters.
function rFilteredBatches() {
  return allBatchesCache.filter(b =>
    (rptState.course === 'ALL' || b.course_name === rptState.course) &&
    (rptState.stream === 'ALL' || b.stream_name === rptState.stream) &&
    (rptState.coord === 'ALL' || b.coordinator_id === rptState.coord) &&
    (rptState.tl === 'ALL' || b.team_lead_id === rptState.tl) &&
    (rptState.stage === 'ALL' || batchStage(b) === rptState.stage));
}
function rFilteredSessions(batches, from, to) {
  const ids = new Set(batches.map(b => b.id));
  return allSessionsCache.filter(s => ids.has(s.batch_id) && (!from || s.session_date >= from) && (!to || s.session_date <= to))
    .sort((a, b) => sessionUtcRange(a.session_date, a.start_time, a.end_time, a.timezone)[0] - sessionUtcRange(b.session_date, b.start_time, b.end_time, b.timezone)[0]);
}
function rFilterText() {
  const [from, to] = rRange();
  const parts = [`Period: ${rNice(from)} – ${rNice(to)}`];
  if (rptState.course !== 'ALL') parts.push(`Course: ${rptState.course}`);
  if (rptState.stream !== 'ALL') parts.push(`Stream: ${rptState.stream}`);
  if (rptState.coord !== 'ALL') parts.push(`Coordinator: ${rStaffName(rptState.coord)}`);
  if (rptState.tl !== 'ALL') parts.push(`Team lead: ${rStaffName(rptState.tl)}`);
  if (rptState.stage !== 'ALL') parts.push(`Batch stage: ${rptState.stage}`);
  return parts.join(' · ');
}

// Per-doctor booking problems (back-to-back within 30 min, overlaps) for a list of sessions.
function rDoctorIssues(sessions) {
  const per = new Map();
  sessions.filter(s => !isOffSession(s) && !s.is_tbc).forEach(s => {
    new Set((s.mentor_ids || []).map(id => (rMentor(id) || {}).mentor_code).filter(Boolean)).forEach(code => {
      if (!per.has(code)) per.set(code, []);
      per.get(code).push({ s, r: sessionUtcRange(s.session_date, s.start_time, s.end_time, s.timezone) });
    });
  });
  const out = new Map();
  per.forEach((list, code) => {
    list.sort((a, b) => a.r[0] - b.r[0]);
    let b2b = 0, clash = 0;
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length && list[j].r[0] < list[i].r[1]; j++) clash++;
      const next = list[i + 1];
      if (next && next.r[0] >= list[i].r[1] && next.r[0] - list[i].r[1] <= 30) b2b++;   // minutes
    }
    out.set(code, { b2b, clash, list });
  });
  return out;
}

// ---------- charts (SVG, hover tooltips via <title>, legend + table always alongside) ----------
function rLegend(items) {
  return `<div class="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-slate-600 mt-2">${items.map(i =>
    `<span class="inline-flex items-center gap-1.5"><span style="width:10px;height:10px;border-radius:3px;background:${i.color};display:inline-block"></span>${esc(i.label)}</span>`).join('')}</div>`;
}
// Stacked bars of session outcomes per week (or month for long periods).
function rTrendChart(buckets) {
  if (!buckets.length) return '<p class="text-sm text-slate-500">No sessions in this period.</p>';
  const W = 760, H = 220, padL = 34, padB = 34, padT = 10, plotH = H - padB - padT;
  const max = Math.max(1, ...buckets.map(b => RPT_BUCKETS.reduce((n, k) => n + b.c[k.key], 0)));
  const step = Math.ceil(max / 4) || 1, top = step * 4;
  const bw = Math.min(46, ((W - padL - 10) / buckets.length) * 0.62);
  const gap = (W - padL - 10) / buckets.length;
  const grid = [0, 1, 2, 3, 4].map(i => { const y = padT + plotH - (i * step / top) * plotH;
    return `<line x1="${padL}" x2="${W - 6}" y1="${y}" y2="${y}" class="rpt-grid"/><text x="${padL - 6}" y="${y + 3}" text-anchor="end" class="rpt-axis">${i * step}</text>`; }).join('');
  const bars = buckets.map((b, i) => {
    const x = padL + gap * i + (gap - bw) / 2;
    let y = padT + plotH;
    const total = RPT_BUCKETS.reduce((n, k) => n + b.c[k.key], 0);
    const segs = RPT_BUCKETS.filter(k => b.c[k.key] > 0).map((k, idx, arr) => {
      const h = (b.c[k.key] / top) * plotH;
      y -= h;
      const isTop = idx === arr.length - 1;
      const gapPx = isTop ? 0 : 2;
      const hh = Math.max(0, h - gapPx), r = isTop ? Math.min(4, hh / 2, bw / 2) : 0;
      // Only the top end of the bar is rounded; segments are separated by a 2px gap.
      const d = `M${x},${y + hh} V${y + r} Q${x},${y} ${x + r},${y} H${x + bw - r} Q${x + bw},${y} ${x + bw},${y + r} V${y + hh} Z`;
      return `<path d="${d}" fill="${k.color}"><title>${esc(b.label)} — ${esc(k.label)}: ${b.c[k.key]}</title></path>`;
    }).join('');
    const hit = `<rect x="${padL + gap * i}" y="${padT}" width="${gap}" height="${plotH}" fill="transparent"><title>${esc(b.label)}: ${total} session${total === 1 ? '' : 's'}\n${RPT_BUCKETS.map(k => `${k.label}: ${b.c[k.key]}`).join('\n')}</title></rect>`;
    const showLabel = buckets.length <= 14 || i % Math.ceil(buckets.length / 14) === 0;
    return `<g class="rpt-bar">${segs}${hit}${showLabel ? `<text x="${x + bw / 2}" y="${H - padB + 16}" text-anchor="middle" class="rpt-axis">${esc(b.short)}</text>` : ''}</g>`;
  }).join('');
  return `<svg viewBox="0 0 ${W} ${H}" class="w-full h-auto" role="img" aria-label="Sessions by outcome over time">${grid}${bars}</svg>${rLegend(RPT_BUCKETS)}`;
}
// Horizontal bars, one hue, for a single measure (e.g. sessions per course).
function rHBars(items, unit) {
  if (!items.length) return '<p class="text-sm text-slate-500">Nothing to show.</p>';
  const max = Math.max(1, ...items.map(i => i.value));
  return `<div class="space-y-1.5">${items.map(i => `
    <div class="grid grid-cols-[minmax(7rem,12rem)_1fr_3.5rem] items-center gap-2 text-xs" title="${esc(i.label)}: ${i.value} ${unit}">
      <span class="truncate text-slate-700">${esc(i.label)}</span>
      <span class="h-3.5 rounded-r-[4px] rpt-hbar" style="width:${Math.max(2, (i.value / max) * 100)}%"></span>
      <span class="text-right font-semibold text-slate-800">${i.value}</span>
    </div>`).join('')}</div>`;
}
function rTrendBuckets(sessions, from, to) {
  const monthly = rDays(from, to) > 190;
  const keys = [];
  if (monthly) { let d = rDate(from); d = new Date(d.getFullYear(), d.getMonth(), 1); while (rIso(d) <= to) { keys.push(rIso(d)); d = new Date(d.getFullYear(), d.getMonth() + 1, 1); } }
  else { for (let w = rWeekStart(from); w <= to; w = addDays(w, 7)) keys.push(w); }
  const map = new Map(keys.map(k => [k, []]));
  sessions.forEach(s => { const k = monthly ? s.session_date.slice(0, 7) + '-01' : rWeekStart(s.session_date); if (map.has(k)) map.get(k).push(s); });
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return keys.map(k => {
    const d = rDate(k);
    return { key: k, list: map.get(k), c: rCountBuckets(map.get(k)),
      label: monthly ? `${MON[d.getMonth()]} ${d.getFullYear()}` : `Week of ${shortDate(k)}`,
      short: monthly ? `${MON[d.getMonth()]}-${d.getFullYear()}` : `${String(d.getDate()).padStart(2, '0')}-${MON[d.getMonth()]}` };
  });
}

// ---------- small render helpers ----------
const rCard = (title, body, extra = '') => `<section class="bg-white rounded-xl border border-slate-200 shadow-sm p-4 md:p-5 rpt-card ${extra}"><h3 class="text-sm font-bold text-slate-800 mb-3">${title}</h3>${body}</section>`;
const rTile = (label, value, sub, tone = '') => `<div class="rpt-tile rounded-xl border p-3 ${tone || 'bg-white border-slate-200'}">
  <p class="text-[11px] font-semibold uppercase tracking-wide text-slate-500">${label}</p>
  <p class="text-2xl font-bold text-slate-900 mt-1">${value}</p>${sub ? `<p class="text-[11px] text-slate-500 mt-0.5">${sub}</p>` : ''}</div>`;
function rTable(cols, rows, opts = {}) {
  if (!rows.length) return `<p class="text-sm text-slate-500 py-4 text-center">${opts.empty || 'No data for these filters.'}</p>`;
  const shown = opts.limit ? rows.slice(0, opts.limit) : rows;
  return `<div class="overflow-x-auto"><table class="w-full text-left border-collapse text-xs rpt-table">
    <thead><tr class="bg-slate-100 text-slate-700 uppercase border-b border-slate-200">${cols.map((c, i) => `<th class="px-2.5 py-2 ${opts.right && opts.right.includes(i) ? 'text-right' : ''}">${esc(c)}</th>`).join('')}</tr></thead>
    <tbody class="divide-y divide-slate-100">${shown.map(r => `<tr>${r.map((v, i) => `<td class="px-2.5 py-2 align-top ${opts.right && opts.right.includes(i) ? 'text-right whitespace-nowrap' : ''}">${opts.html && opts.html.includes(i) ? v : esc(v ?? '')}</td>`).join('')}</tr>`).join('')}</tbody>
  </table></div>${opts.limit && rows.length > opts.limit ? `<p class="text-[11px] text-slate-500 mt-2">Showing the first ${opts.limit} of ${rows.length} rows on screen. Downloads include all rows. <button type="button" onclick="rptState.regLimit = 100000; renderReportsTab()" class="font-semibold text-blue-800 hover:underline">Show all</button></p>` : ''}`;
}
const rStageCell = b => batchStageBadge(b);
const rBar = (pct, tone) => pct === null ? '—' : `<div class="flex items-center gap-2 min-w-[7rem]"><span class="flex-1 h-2 rounded-full bg-slate-200 overflow-hidden"><span class="block h-full rounded-full ${tone || 'rpt-prog'}" style="width:${Math.min(100, pct)}%"></span></span><span class="w-9 text-right font-semibold">${pct}%</span></div>`;

// =====================================================================
// Report builders: each returns { html, sheets: [{ name, cols, rows }] }
// =====================================================================

function buildSummary() {
  const [from, to] = rRange();
  const batches = rFilteredBatches();
  const ses = rFilteredSessions(batches, from, to);
  const live = ses.filter(s => !isOffSession(s));
  const c = rCountBuckets(ses);
  const today = localDateStr();
  const stageCount = Object.fromEntries(BATCH_STAGES.map(st => [st.key, batches.filter(b => batchStage(b) === st.key).length]));
  const hoursDone = ses.filter(s => rBucket(s) === 'conducted').reduce((n, s) => n + rHours(s), 0);
  const hoursPlanned = live.reduce((n, s) => n + rHours(s), 0);
  const past = ses.filter(s => rSessionEnded(s) && !isOffSession(s));
  const delivery = rPct(c.conducted, past.length);
  const confirmRate = rPct(c.conducted + c.confirmed, live.length);
  const cancelRate = rPct(c.cancelled, ses.length);
  const activeDocs = new Set(allMentorsCache.filter(m => m.is_active).map(m => m.mentor_code));
  const usedDocs = new Set(live.filter(s => !s.is_tbc).flatMap(s => (s.mentor_ids || []).map(id => (rMentor(id) || {}).mentor_code)).filter(Boolean));
  const issues = rDoctorIssues(ses);
  const clashes = [...issues.values()].reduce((n, x) => n + x.clash, 0);
  const b2b = [...issues.values()].reduce((n, x) => n + x.b2b, 0);
  // Attention items (always as of today, within the filtered batches)
  const allSes = rFilteredSessions(batches);
  const noMentorSoon = allSes.filter(s => s.session_date >= today && s.session_date <= addDays(today, 7) && rBucket(s) === 'tbc');
  const pastUnconfirmed = allSes.filter(s => rSessionEnded(s) && ['pending', 'tbc'].includes(rBucket(s)));
  const droppedOpen = allSes.filter(s => s.session_date >= today && !isOffSession(s) && batchStage(rBatch(s.batch_id)) === 'Dropped');
  const inactiveBooked = allSes.filter(s => s.session_date >= today && !isOffSession(s) && (s.mentor_ids || []).some(id => { const m = rMentor(id); return m && m.status !== 'Active'; }));

  // Course-wise
  const courses = [...new Set(batches.map(b => b.course_name))].sort();
  const courseRows = courses.map(cn => {
    const bs = batches.filter(b => b.course_name === cn);
    const cs = ses.filter(s => bs.some(b => b.id === s.batch_id));
    const cc = rCountBuckets(cs);
    const lv = cs.filter(s => !isOffSession(s));
    return [cn, bs.filter(b => batchStage(b) === 'Running').length, bs.filter(b => batchStage(b) === 'Upcoming').length, bs.length,
      cs.length, cc.conducted, cc.confirmed, cc.pending, cc.tbc, cc.postponed, cc.notdone, cc.cancelled, rH(lv.reduce((n, s) => n + rHours(s), 0)),
      rPctTxt(rPct(cc.conducted + cc.confirmed, lv.length))];
  });
  const courseCols = ['Course', 'Running batches', 'Upcoming batches', 'Batches in scope', 'Sessions', 'Conducted', 'Confirmed (upcoming)', 'Awaiting confirmation', 'Mentor TBC', 'Postponed', 'Not done', 'Cancelled', 'Hours planned', 'Confirmation rate'];
  const trend = rTrendBuckets(ses, from, to);

  const attention = [
    [noMentorSoon.length, 'sessions in the next 7 days have no mentor', 'high'],
    [pastUnconfirmed.length, 'past sessions are still unconfirmed or TBC (status not updated)', 'med'],
    [inactiveBooked.length, 'upcoming sessions are booked with a mentor who is no longer Active', 'high'],
    [clashes, 'mentor double-bookings in this period', 'high'],
    [droppedOpen.length, 'upcoming sessions still open in Dropped batches', 'med']
  ];
  const tone = { high: 'bg-red-50 border-red-200 text-red-800', med: 'bg-amber-50 border-amber-200 text-amber-800' };
  const html = `
    <div class="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-6 gap-3">
      ${rTile('Batches in scope', batches.length, BATCH_STAGES.map(st => `${st.dot} ${stageCount[st.key]}`).join(' &nbsp;'))}
      ${rTile('Sessions in period', ses.length, `${rH(hoursPlanned)} h planned`)}
      ${rTile('Conducted', c.conducted, `${rH(hoursDone)} h delivered`, 'bg-emerald-50 border-emerald-200')}
      ${rTile('Delivery rate', rPctTxt(delivery), 'conducted ÷ sessions already past')}
      ${rTile('Confirmation rate', rPctTxt(confirmRate), 'confirmed or conducted ÷ not cancelled')}
      ${rTile('Cancellation rate', rPctTxt(cancelRate), `${c.cancelled} cancelled`)}
      ${rTile('Awaiting confirmation', c.pending, 'mentor assigned, not confirmed', c.pending ? 'bg-amber-50 border-amber-200' : '')}
      ${rTile('Mentor TBC', c.tbc, 'no mentor yet', c.tbc ? 'bg-amber-50 border-amber-200' : '')}
      ${rTile('Postponed', c.postponed, 'new date not fixed yet')}
      ${rTile('Not done', c.notdone, 'marked “Not done”')}
      ${rTile('Mentors used', usedDocs.size, `of ${activeDocs.size} active mentors`)}
      ${rTile('Back-to-back', b2b, 'gaps of 30 min or less')}
      ${rTile('Double-bookings', clashes, 'overlapping sessions', clashes ? 'bg-red-50 border-red-200' : '')}
    </div>
    <div class="grid grid-cols-1 xl:grid-cols-3 gap-4">
      ${rCard('Sessions by outcome over time', rTrendChart(trend), 'xl:col-span-2')}
      ${rCard('Needs attention (as of today)', `<div class="space-y-2">${attention.map(([n, t, sev]) => `
        <div class="flex items-start gap-2 rounded-lg border px-3 py-2 text-xs ${n ? tone[sev] : 'bg-slate-50 border-slate-200 text-slate-600'}">
          <span class="font-bold text-base leading-none w-8 text-right">${n}</span><span>${n ? '' : '✓ '}${esc(t)}</span></div>`).join('')}</div>`)}
    </div>
    ${rCard('Course-wise summary', rTable(courseCols, courseRows, { right: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] }))}
    ${rCard('Sessions by course', rHBars(courseRows.map(r => ({ label: r[0], value: r[4] })).sort((a, b) => b.value - a.value), 'sessions'))}`;
  const kpis = [['Batches in scope', batches.length], ...BATCH_STAGES.map(st => [`Batches ${st.label}`, stageCount[st.key]]),
    ['Sessions in period', ses.length], ['Hours planned', rH(hoursPlanned)], ['Conducted', c.conducted], ['Hours delivered', rH(hoursDone)],
    ['Confirmed (upcoming)', c.confirmed], ['Awaiting confirmation', c.pending], ['Mentor TBC', c.tbc], ['Postponed', c.postponed], ['Not done', c.notdone], ['Cancelled', c.cancelled],
    ['Delivery rate', rPctTxt(delivery)], ['Confirmation rate', rPctTxt(confirmRate)], ['Cancellation rate', rPctTxt(cancelRate)],
    ['Mentors used', usedDocs.size], ['Active mentors', activeDocs.size], ['Back-to-back', b2b], ['Double-bookings', clashes],
    ...attention.map(([n, t]) => [`Attention: ${t}`, n])];
  return { html, sheets: [{ name: 'Summary', cols: ['Measure', 'Value'], rows: kpis }, { name: 'By course', cols: courseCols, rows: courseRows },
    { name: 'Trend', cols: ['Period', ...RPT_BUCKETS.map(b => b.label), 'Total'], rows: trend.map(t => [t.label, ...RPT_BUCKETS.map(b => t.c[b.key]), t.list.length]) }] };
}

function buildCourses() {
  const [from, to] = rRange();
  const today = localDateStr();
  const batches = rFilteredBatches();
  const order = { Running: 0, Upcoming: 1, Completed: 2, Dropped: 3 };
  const rows = [...batches].sort((a, b) => order[batchStage(a)] - order[batchStage(b)] || String(a.course_name).localeCompare(b.course_name)).map(b => {
    const all = effectiveBatchSessions(b);   // clubbed batches include the main batch's sessions from their join date
    const c = rCountBuckets(all);
    const lv = all.filter(s => !isOffSession(s));
    const inPeriod = all.filter(s => s.session_date >= from && s.session_date <= to && !isOffSession(s)).length;
    const progress = rPct(c.conducted, lv.length);
    let elapsed = null;
    if (b.start_date && b.end_date) elapsed = Math.max(0, Math.min(100, Math.round(((rDate(today) - rDate(b.start_date)) / Math.max(1, rDate(b.end_date) - rDate(b.start_date))) * 100)));
    let health = '—';
    const stage = batchStage(b);
    if (stage === 'Dropped') health = 'Dropped';
    else if (!lv.length) health = stage === 'Upcoming' ? 'No sessions yet' : 'No sessions scheduled';
    else if (stage === 'Running' && elapsed !== null && progress !== null) health = progress + 15 < elapsed ? 'Behind schedule' : 'On track';
    else if (stage === 'Completed') health = c.pending + c.tbc > 0 ? 'Statuses to update' : 'Closed';
    else health = c.tbc ? `${c.tbc} without mentor` : 'Planned';
    const next = all.filter(s => s.session_date >= today && !isOffSession(s)).sort((x, y) => (x.session_date + x.start_time).localeCompare(y.session_date + y.start_time))[0];
    const kd = (keyDatesCache || []).filter(k => keyDateAppliesTo(k, b) && k.event_date >= today).sort((x, y) => x.event_date.localeCompare(y.event_date))[0];
    return { b, stage, c, total: lv.length, inPeriod, progress, elapsed, health, next, kd };
  });
  const cols = ['Batch ID', 'Batch name', 'Course', 'Stream', 'Stage', 'Start', 'End', 'Coordinator', 'Team lead', 'Sessions (not cancelled)', `Sessions in period`,
    'Conducted', 'Confirmed (upcoming)', 'Awaiting confirmation', 'Mentor TBC', 'Postponed', 'Not done', 'Cancelled', 'Sessions conducted %', 'Batch time elapsed %', 'Health', 'Next session', 'Next key date'];
  const data = rows.map(r => [r.b.batch_code, r.b.batch_name, r.b.course_name, r.b.stream_name, r.stage, r.b.start_date || '', r.b.end_date || '', rStaffName(r.b.coordinator_id), rStaffName(r.b.team_lead_id),
    r.total, r.inPeriod, r.c.conducted, r.c.confirmed, r.c.pending, r.c.tbc, r.c.postponed, r.c.notdone, r.c.cancelled, rPctTxt(r.progress), rPctTxt(r.elapsed), r.health,
    r.next ? fmtSlot(r.next.session_date, r.next.start_time, r.next.end_time, r.next.timezone) : '', r.kd ? `${r.kd.label} ${fmtDMY(r.kd.event_date)}` : '']);
  const healthTone = h => /Behind|without|update/.test(h) ? 'text-amber-800 font-semibold' : /Dropped/.test(h) ? 'text-red-700 font-semibold' : /On track|Closed/.test(h) ? 'text-emerald-700 font-semibold' : 'text-slate-600';
  const screen = rows.map(r => [
    `<button type="button" onclick="openBatchWorkspace('${esc(r.b.id)}')" class="font-mono font-bold text-blue-900 hover:underline">${esc(r.b.batch_code || '-')}</button><div class="text-[11px] text-slate-500 max-w-[14rem] truncate" title="${esc(r.b.batch_name)}">${esc(r.b.batch_name)}</div>`,
    `${esc(r.b.course_name)}<div class="text-[11px] text-blue-700">${esc(r.b.stream_name)}</div>`,
    `${rStageCell(r.b)}<div class="text-[11px] text-slate-500 mt-1 whitespace-nowrap">${esc(rNice(r.b.start_date))} – ${esc(rNice(r.b.end_date))}</div>`,
    `<div class="text-[11px]">${esc(rStaffName(r.b.coordinator_id))}</div><div class="text-[11px] text-slate-500">TL: ${esc(rStaffName(r.b.team_lead_id))}</div>`,
    `<b>${r.c.conducted}</b> / ${r.total}`, rBar(r.progress), rBar(r.elapsed, 'rpt-prog-muted'),
    `${r.c.pending ? `<span class="text-amber-800">${r.c.pending} awaiting</span><br>` : ''}${r.c.tbc ? `<span class="text-orange-800">${r.c.tbc} TBC</span><br>` : ''}${r.c.postponed ? `${r.c.postponed} postponed<br>` : ''}${r.c.notdone ? `${r.c.notdone} not done<br>` : ''}${r.c.cancelled ? `<span class="text-red-700">${r.c.cancelled} cancelled</span>` : ''}${!(r.c.pending + r.c.tbc + r.c.notdone + r.c.cancelled) ? '—' : ''}`,
    `<span class="${healthTone(r.health)}">${esc(r.health)}</span>`,
    `${r.next ? `<div class="whitespace-nowrap">${esc(shortDate(r.next.session_date))}</div>` : '—'}${r.kd ? `<div class="text-[11px] text-purple-800 whitespace-nowrap">📌 ${esc(r.kd.label)} ${esc(shortDate(r.kd.event_date))}</div>` : ''}`]);
  const html = `
    <p class="text-xs text-slate-500">Each batch's figures cover its <b>whole schedule</b>; "Sessions in period" uses the period above. <b>Health</b>: a running batch is "Behind schedule" when the share of sessions conducted is more than 15 points below the share of its course time already elapsed.</p>
    ${rCard(`Batches (${rows.length})`, rTable(['Batch', 'Course / stream', 'Stage & dates', 'Owners', 'Conducted / total', 'Sessions conducted', 'Time elapsed', 'Open items', 'Health', 'Next session / key date'], screen,
      { html: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], empty: 'No batches match these filters.' }))}`;
  return { html, sheets: [{ name: 'Course execution', cols, rows: data }] };
}

function buildRegister() {
  const [from, to] = rRange();
  const ses = rFilteredSessions(rFilteredBatches(), from, to);
  const cols = ['Date', 'Day', 'Start', 'End', 'Time zone', 'Hours', 'Batch ID', 'Batch name', 'Course', 'Stream', 'Session no', 'Topic', 'Mentor(s)', 'Outcome', 'Status', 'Coordinator', 'Team lead', 'Remarks'];
  const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const rows = ses.map(s => { const b = rBatch(s.batch_id) || {};
    return [s.session_date, DAY[rDate(s.session_date).getDay()], String(s.start_time).slice(0, 5), String(s.end_time).slice(0, 5), s.timezone, rH(rHours(s)),
      b.batch_code || '', b.batch_name || '', b.course_name || '', b.stream_name || '', s.session_no || '', s.session_name || '', rMentorNames(s),
      rBucketLabel(rBucket(s)), s.confirmation_status, b.coordinator_id || '', b.team_lead_id || '', s.remarks || '']; });
  const c = rCountBuckets(ses);
  const chips = RPT_BUCKETS.map(k => `<span class="inline-flex items-center gap-1.5 text-[11px] px-2 py-1 rounded-full border border-slate-200 bg-white"><span style="width:8px;height:8px;border-radius:99px;background:${k.color};display:inline-block"></span>${esc(k.label)} <b>${c[k.key]}</b></span>`).join(' ');
  const screen = rows.map((r, i) => [`<span class="whitespace-nowrap">${esc(shortDate(r[0]))}</span><div class="text-[11px] text-slate-500">${esc(r[1])} · ${esc(r[2])}–${esc(r[3])} ${esc(r[4])}</div>`,
    `<span class="font-mono font-bold text-blue-900">${esc(r[6])}</span><div class="text-[11px] text-slate-500">${esc(r[8])} / ${esc(r[9])}</div>`,
    `${esc(r[10])} <span class="text-slate-500">${esc(r[11])}</span>`, esc(r[12]),
    `<span class="inline-flex items-center gap-1.5"><span style="width:8px;height:8px;border-radius:99px;background:${(RPT_BUCKETS.find(k => k.label === r[13]) || {}).color};display:inline-block"></span>${esc(r[13])}</span>`,
    esc(r[15]), esc(r[17])]);
  const html = `<div class="flex flex-wrap gap-2">${chips}</div>
    ${rCard(`Sessions ${esc(rNice(from))} – ${esc(rNice(to))} (${rows.length})`, rTable(['When', 'Batch', 'Session', 'Mentor(s)', 'Outcome', 'Coordinator', 'Remarks'], screen,
      { html: [0, 1, 2, 3, 4, 5, 6], limit: rptState.regLimit, empty: 'No sessions in this period for these filters.' }))}`;
  return { html, sheets: [{ name: 'Session register', cols, rows }] };
}

function buildMentors() {
  const [from, to] = rRange();
  const batches = rFilteredBatches();
  const ses = rFilteredSessions(batches, from, to).filter(s => !isOffSession(s));
  const weeks = Math.max(1, rDays(from, to) / 7);
  const docs = new Map();
  allMentorsCache.forEach(m => {
    if (!docs.has(m.mentor_code)) docs.set(m.mentor_code, { code: m.mentor_code, name: m.name, roles: new Set(), courses: new Set(), streams: new Set(), active: false, cap: 0, statuses: new Set() });
    const d = docs.get(m.mentor_code);
    if (m.status !== 'Not eligible') { const cs = extractMentorCourseStream(m); d.courses.add(cs.course); d.streams.add(`${cs.course} / ${cs.stream}`); if (m.designation) d.roles.add(m.designation); d.statuses.add(m.status); }
    if (m.is_active) d.active = true;
    d.cap = Math.max(d.cap, Number(m.weekly_max_hours || 15));
  });
  const issues = rDoctorIssues(ses);
  const per = new Map();
  ses.filter(s => !s.is_tbc).forEach(s => new Set((s.mentor_ids || []).map(id => (rMentor(id) || {}).mentor_code).filter(Boolean)).forEach(code => {
    if (!per.has(code)) per.set(code, []); per.get(code).push(s); }));
  const rows = [];
  docs.forEach(d => {
    const list = per.get(d.code) || [];
    if (!list.length && (!rptState.showIdle || !d.active)) return;
    if (rptState.course !== 'ALL' && !d.courses.has(rptState.course) && !list.length) return;
    const hours = list.reduce((n, s) => n + rHours(s), 0);
    const byWeek = new Map(); list.forEach(s => { const w = rWeekStart(s.session_date); byWeek.set(w, (byWeek.get(w) || 0) + rHours(s)); });
    const peak = Math.max(0, ...byWeek.values());
    const util = rPct(hours, d.cap * weeks);
    const is = issues.get(d.code) || { b2b: 0, clash: 0 };
    const batchSet = new Set(list.map(s => s.batch_id));
    const c = rCountBuckets(list);
    const flags = [];
    if (is.clash) flags.push(`${is.clash} double-booked`);
    if (peak > d.cap) flags.push(`over weekly limit (${rH(peak)}h > ${d.cap}h)`);
    if (is.b2b) flags.push(`${is.b2b} back-to-back`);
    if (!d.active && list.length) flags.push('booked but not Active');
    if (!list.length) flags.push('no sessions');
    rows.push({ d, list, hours, peak, util, is, batches: batchSet.size, c, flags,
      status: d.active ? 'Active' : [...d.statuses].map(mentorStatusLabel).join(', ') || 'Not eligible' });
  });
  rows.sort((a, b) => b.hours - a.hours || a.d.name.localeCompare(b.d.name));
  const used = rows.filter(r => r.list.length), idle = rows.filter(r => !r.list.length);
  const over = rows.filter(r => r.peak > r.d.cap), clashDocs = rows.filter(r => r.is.clash);
  const cols = ['Mentor code', 'Mentor', 'Role(s)', 'Status', 'Courses', 'Sessions', 'Hours', 'Weekly limit (h)', 'Busiest week (h)', 'Utilisation %', 'Batches', 'Conducted', 'Upcoming confirmed', 'Awaiting confirmation', 'Not done', 'Back-to-back', 'Double-bookings', 'Flags'];
  const data = rows.map(r => [r.d.code, r.d.name, [...r.d.roles].join(', '), r.status, [...r.d.courses].join(', '), r.list.length, rH(r.hours), r.d.cap, rH(r.peak), rPctTxt(r.util), r.batches,
    r.c.conducted, r.c.confirmed, r.c.pending, r.c.notdone, r.is.b2b, r.is.clash, r.flags.join('; ')]);
  const screen = rows.map(r => [`<div class="font-semibold text-slate-900">${esc(r.d.name)}</div><div class="text-[11px] text-slate-500">${esc(r.d.code)}${r.d.roles.size ? ' · ' + esc([...r.d.roles].join(', ')) : ''}</div>`,
    esc([...r.d.courses].join(', ')), `<b>${r.list.length}</b>`, rH(r.hours), `${rH(r.peak)} / ${r.d.cap}`, rBar(r.util, r.util > 100 ? 'rpt-prog-warn' : ''), r.batches,
    r.flags.length ? r.flags.map(f => `<span class="inline-block mr-1 mb-1 px-1.5 py-0.5 rounded border text-[10px] ${/double|over|not Active/.test(f) ? 'bg-red-50 border-red-200 text-red-800' : /no sessions/.test(f) ? 'bg-slate-100 border-slate-200 text-slate-600' : 'bg-amber-50 border-amber-200 text-amber-800'}">${esc(f)}</span>`).join('') : '—']);
  const html = `
    <div class="grid grid-cols-2 md:grid-cols-5 gap-3">
      ${rTile('Mentors with sessions', used.length, `${ses.filter(s => !s.is_tbc).length} sessions with a mentor`)}
      ${rTile('Active mentors with none', idle.length, 'in this period')}
      ${rTile('Over weekly limit', over.length, 'in their busiest week', over.length ? 'bg-amber-50 border-amber-200' : '')}
      ${rTile('Double-booked mentors', clashDocs.length, 'overlapping sessions', clashDocs.length ? 'bg-red-50 border-red-200' : '')}
      ${rTile('Hours allocated', rH(used.reduce((n, r) => n + r.hours, 0)), `average ${used.length ? rH(used.reduce((n, r) => n + r.hours, 0) / used.length) : 0} h per mentor`)}
    </div>
    <label class="flex items-center gap-2 text-xs text-slate-600"><input type="checkbox" ${rptState.showIdle ? 'checked' : ''} onchange="rptState.showIdle = this.checked; renderReportsTab()"> Include active mentors with no sessions</label>
    ${rCard('Top 15 mentors by hours', rHBars(used.slice(0, 15).map(r => ({ label: r.d.name, value: rH(r.hours) })), 'hours'))}
    ${rCard(`Mentors (${rows.length})`, rTable(['Mentor', 'Courses', 'Sessions', 'Hours', 'Busiest week / limit (h)', 'Utilisation', 'Batches', 'Flags'], screen,
      { html: [0, 2, 5, 7], right: [2, 3, 4, 6], limit: 200, empty: 'No mentors match these filters.' }))}
    <p class="text-[11px] text-slate-500">Utilisation = hours in the period ÷ (weekly limit × weeks in the period). Cancelled and TBC sessions are left out. One row per doctor, across all their streams.</p>`;
  return { html, sheets: [{ name: 'Mentor allocation', cols, rows: data }] };
}

function buildTeam() {
  const [from, to] = rRange();
  const today = localDateStr();
  const batches = rFilteredBatches();
  const staff = (staffCache || []).filter(u => ['Coordinator', 'TeamLead'].includes(u.role) || batches.some(b => b.coordinator_id === u.user_id || b.team_lead_id === u.user_id));
  const rows = staff.map(u => {
    const asCo = batches.filter(b => b.coordinator_id === u.user_id);
    const asTl = batches.filter(b => b.team_lead_id === u.user_id);
    const mine = [...new Map([...asCo, ...asTl].map(b => [b.id, b])).values()];
    const st = k => mine.filter(b => batchStage(b) === k).length;
    const ses = rFilteredSessions(mine, from, to);
    const c = rCountBuckets(ses);
    const allMine = rFilteredSessions(mine);
    const next7 = allMine.filter(s => s.session_date >= today && s.session_date <= addDays(today, 6) && !isOffSession(s)).length;
    const stale = allMine.filter(s => rSessionEnded(s) && ['pending', 'tbc'].includes(rBucket(s))).length;
    const streams = (streamOwnersCache || []).filter(o => o.coordinator_id === u.user_id || o.team_lead_id === u.user_id).length;
    const live = ses.filter(s => !isOffSession(s));
    return { u, asCo: asCo.length, asTl: asTl.length, running: st('Running'), upcoming: st('Upcoming'), completed: st('Completed'), dropped: st('Dropped'),
      ses: live.length, c, next7, stale, streams, confirm: rPct(c.conducted + c.confirmed, live.length), perWeek: rH(live.length / Math.max(1, rDays(from, to) / 7)) };
  }).sort((a, b) => (b.running + b.upcoming) - (a.running + a.upcoming) || b.ses - a.ses);
  const cols = ['User ID', 'Name', 'Role', 'Active', 'Streams owned', 'Batches as coordinator', 'Batches as team lead', 'Running', 'Upcoming', 'Completed', 'Dropped',
    'Sessions in period', 'Sessions per week', 'Conducted', 'Awaiting confirmation', 'Mentor TBC', 'Confirmation rate', 'Sessions next 7 days', 'Past sessions not updated'];
  const data = rows.map(r => [r.u.user_id, r.u.full_name, r.u.role, r.u.is_active === false ? 'No' : 'Yes', r.streams, r.asCo, r.asTl, r.running, r.upcoming, r.completed, r.dropped,
    r.ses, r.perWeek, r.c.conducted, r.c.pending, r.c.tbc, rPctTxt(r.confirm), r.next7, r.stale]);
  const screen = rows.map(r => [`<div class="font-semibold text-slate-900">${esc(r.u.full_name)}</div><div class="text-[11px] text-slate-500">${esc(r.u.user_id)} · ${esc(roleLabel(r.u.role))}${r.u.is_active === false ? ' · inactive' : ''}</div>`,
    r.streams, `🟢 ${r.running} &nbsp;🔵 ${r.upcoming} &nbsp;⚪ ${r.completed}${r.dropped ? ` &nbsp;🔴 ${r.dropped}` : ''}`, `<b>${r.ses}</b> <span class="text-[11px] text-slate-500">(${r.perWeek}/wk)</span>`,
    rBar(r.confirm), r.c.pending + r.c.tbc ? `<span class="text-amber-800 font-semibold">${r.c.pending + r.c.tbc}</span>` : '0', r.next7,
    r.stale ? `<span class="text-red-700 font-semibold">${r.stale}</span>` : '0']);
  const html = `
    <p class="text-xs text-slate-500">Batches count when the person is the batch's coordinator or team lead. Session figures use the period above; "next 7 days" and "past sessions not updated" are as of today.</p>
    ${rCard('Active + upcoming batches per person', rHBars(rows.filter(r => r.running + r.upcoming).map(r => ({ label: r.u.full_name, value: r.running + r.upcoming })), 'batches'))}
    ${rCard(`Team (${rows.length})`, rTable(['Person', 'Streams owned', 'Batches by stage', 'Sessions in period', 'Confirmation rate', 'Awaiting / TBC', 'Next 7 days', 'Past not updated'], screen,
      { html: [0, 2, 3, 4, 5, 7], right: [1, 6], empty: 'No coordinators or team leads found. Create them in Manage Users.' }))}`;
  return { html, sheets: [{ name: 'Team workload', cols, rows: data }] };
}

async function rLoadChangeLog(from, to) {
  if (!can('activity_log')) return null;
  const key = `${from}|${to}`;
  if (rptState.logKey === key && rptState.log) return rptState.log;
  const { data, error } = await db.from('activity_log').select('id, at, user_id, user_name, action, entity, entity_id, batch_id, summary')
    .eq('entity', 'Session').gte('at', rDate(from).toISOString()).lt('at', rDate(addDays(to, 1)).toISOString()).order('at', { ascending: true }).limit(5000);
  if (error) return null;
  rptState.log = data || []; rptState.logKey = key;
  return rptState.log;
}

async function buildOps() {
  const [from, to] = rRange();
  const batches = rFilteredBatches();
  const ses = rFilteredSessions(batches, from, to);
  const trend = rTrendBuckets(ses, from, to);
  const weekRows = trend.map(t => { const lv = t.list.filter(s => !isOffSession(s));
    return [t.label, t.list.length, t.c.conducted, t.c.confirmed, t.c.pending, t.c.tbc, t.c.postponed, t.c.notdone, t.c.cancelled,
      rPctTxt(rPct(t.c.conducted + t.c.confirmed, lv.length)), rPctTxt(rPct(t.c.cancelled, t.list.length)), rH(lv.reduce((n, s) => n + rHours(s), 0))]; });
  const weekCols = ['Period', 'Scheduled', 'Conducted', 'Confirmed (upcoming)', 'Awaiting confirmation', 'Mentor TBC', 'Postponed', 'Not done', 'Cancelled', 'Confirmation rate', 'Cancellation rate', 'Hours'];
  // Planning lead time: days between a session being created and taking place.
  const created = ses.filter(s => s.created_at);
  const leads = created.map(s => Math.round((rDate(s.session_date) - rDate(String(s.created_at).slice(0, 10))) / 86400000)).filter(n => n >= 0);
  const avgLead = leads.length ? Math.round(leads.reduce((a, b) => a + b, 0) / leads.length) : null;
  const short = leads.filter(n => n < 7).length;
  const ids = new Set(batches.map(b => b.id));
  const log = await rLoadChangeLog(from, to);
  let changeHtml = '', changeSheet = null;
  if (log) {
    const mine = log.filter(r => !r.batch_id || ids.has(r.batch_id));
    const resched = mine.filter(r => /rescheduled/i.test(r.summary));
    const mentorCh = mine.filter(r => /mentor changed/i.test(r.summary));
    const cancels = mine.filter(r => /→ Cancelled/.test(r.summary));
    const added = mine.filter(r => r.action === 'Created');
    // Last-minute: changes made within 48 hours of the session's (current) start time.
    const lastMinute = mine.filter(r => r.action === 'Updated' && /rescheduled|mentor changed|→ Cancelled/i.test(r.summary)).filter(r => {
      const s = allSessionsCache.find(x => x.id === r.entity_id); if (!s) return false;
      const start = sessionUtcRange(s.session_date, s.start_time, s.end_time, s.timezone)[0] * 60000;
      const at = new Date(r.at).getTime(); return start - at >= 0 && start - at <= 48 * 3600000; });
    const byUser = new Map(); mine.forEach(r => { const k = r.user_name || r.user_id; byUser.set(k, (byUser.get(k) || 0) + 1); });
    changeHtml = `<div class="grid grid-cols-2 md:grid-cols-5 gap-3">
        ${rTile('Sessions added', added.length, 'created in the period')}
        ${rTile('Reschedules', resched.length, 'date or time changed')}
        ${rTile('Mentor changes', mentorCh.length, 'mentor swapped')}
        ${rTile('Cancellations', cancels.length, 'status set to Cancelled')}
        ${rTile('Last-minute changes', lastMinute.length, 'within 48 h of the session', lastMinute.length ? 'bg-amber-50 border-amber-200' : '')}
      </div>
      ${rCard('Session changes by person', rHBars([...byUser.entries()].map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value), 'changes'))}`;
    changeSheet = { name: 'Session changes', cols: ['When', 'User ID', 'Name', 'Action', 'Batch', 'What happened', 'Last-minute (≤48 h)'],
      rows: mine.map(r => [fmtDMYTime(r.at), r.user_id, r.user_name, r.action, (rBatch(r.batch_id) || {}).batch_code || '', r.summary, lastMinute.includes(r) ? 'Yes' : '']) };
  } else {
    changeHtml = `<p class="text-xs text-slate-500 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2">Change history (reschedules, mentor swaps, cancellations, last-minute changes) comes from the Activity Log, which only SuperAdmins can see.</p>`;
  }
  const html = `
    <div class="grid grid-cols-2 md:grid-cols-4 gap-3">
      ${rTile('Average planning lead time', avgLead === null ? '—' : `${avgLead} days`, 'from a session being added to it taking place')}
      ${rTile('Added less than 7 days ahead', short, `of ${leads.length} sessions`, short ? 'bg-amber-50 border-amber-200' : '')}
      ${rTile('Not done', rCountBuckets(ses).notdone, 'sessions that did not happen')}
      ${rTile('Cancelled', rCountBuckets(ses).cancelled, `${rPctTxt(rPct(rCountBuckets(ses).cancelled, ses.length))} of sessions`)}
    </div>
    ${rCard('Change history', changeHtml)}
    ${rCard('Sessions by outcome over time', rTrendChart(trend))}
    ${rCard('Period by period', rTable(weekCols, weekRows, { right: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] }))}`;
  const sheets = [{ name: 'Efficiency by period', cols: weekCols, rows: weekRows },
    { name: 'Planning', cols: ['Measure', 'Value'], rows: [['Average planning lead time (days)', avgLead ?? ''], ['Sessions added less than 7 days ahead', short], ['Sessions with a known creation date', leads.length]] }];
  if (changeSheet) sheets.push(changeSheet);
  return { html, sheets };
}

const RPT_BUILDERS = { summary: buildSummary, courses: buildCourses, register: buildRegister, mentors: buildMentors, team: buildTeam, ops: buildOps };

// =====================================================================
// Tab rendering, filters and downloads
// =====================================================================
function rptSet(field, value) {
  rptState[field] = value;
  if (field === 'course') rptState.stream = 'ALL';
  if (field === 'preset' && value !== 'custom') { const [f, t] = rPresetRange(value); rptState.from = f; rptState.to = t; }
  if (field === 'from' || field === 'to') rptState.preset = 'custom';
  if (field === 'report') rptState.regLimit = 300;
  renderReportsTab();
}
function rptReset() { Object.assign(rptState, { preset: 'this_month', course: 'ALL', stream: 'ALL', coord: 'ALL', tl: 'ALL', stage: 'ALL' }); rptSet('preset', 'this_month'); }

let __rptRender = 0;
async function renderReportsTab() {
  const box = document.getElementById('home-tab-mgmt');
  if (!box) return;
  if (!canSeeReports()) { box.innerHTML = '<div class="bg-white rounded-xl border border-slate-200 p-6 text-sm text-slate-600">Management reports are available to SuperAdmins and Team Leads.</div>'; return; }
  const [from, to] = rRange();
  const courses = [...new Set(allBatchesCache.map(b => b.course_name))].sort();
  const streams = [...new Set(allBatchesCache.filter(b => rptState.course === 'ALL' || b.course_name === rptState.course).map(b => b.stream_name))].sort();
  const staff = staffCache || [];
  const coords = [...new Set(allBatchesCache.map(b => b.coordinator_id).filter(Boolean))].sort();
  const tls = [...new Set(allBatchesCache.map(b => b.team_lead_id).filter(Boolean))].sort();
  const opt = (v, l, cur) => `<option value="${esc(v)}" ${v === cur ? 'selected' : ''}>${esc(l)}</option>`;
  const sel = 'w-full border border-slate-300 rounded-lg px-2 py-1.5 text-xs bg-white mt-1';
  const lbl = 'text-[11px] font-semibold text-slate-600';
  const cur = RPT_LIST.find(r => r.key === rptState.report);
  const ticket = ++__rptRender;
  box.innerHTML = `
    <div class="space-y-4" id="rpt-root">
      <div class="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 class="hidden md:block text-lg font-bold text-slate-800">Management Reports</h2>
          <p class="text-xs text-slate-500">Live figures from the scheduling database. Generated ${esc(fmtDMYTime(new Date()))} by ${esc(currentUser.full_name)}.</p>
        </div>
        <div class="flex flex-wrap gap-2 rpt-noprint">
          ${can('reports', 'export') ? `<button type="button" onclick="rptDownloadCsv()" class="px-3 py-2 border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold rounded-lg">⬇ CSV (this report)</button>
          <button type="button" onclick="rptDownloadExcel()" class="px-3 py-2 bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold rounded-lg">⬇ Excel (all reports)</button>` : ''}
          <button type="button" onclick="rptPrint()" class="px-3 py-2 bg-blue-900 hover:bg-blue-800 text-white text-xs font-semibold rounded-lg">🖨 Print / PDF</button>
        </div>
      </div>
      <div class="flex flex-wrap gap-2 rpt-noprint" role="tablist" aria-label="Report">
        ${RPT_LIST.map(r => `<button type="button" role="tab" aria-selected="${r.key === rptState.report}" onclick="rptSet('report', '${r.key}')"
          class="px-3 py-2 rounded-lg text-xs font-semibold border ${r.key === rptState.report ? 'bg-blue-900 text-white border-blue-900' : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'}">${r.icon} ${esc(r.label)}</button>`).join('')}
      </div>
      <div class="bg-white rounded-xl border border-slate-200 shadow-sm p-3 grid grid-cols-2 md:grid-cols-4 xl:grid-cols-8 gap-2 items-end rpt-noprint">
        <label class="${lbl}">Period<select onchange="rptSet('preset', this.value)" class="${sel}">${RPT_PRESETS.map(([v, l]) => opt(v, l, rptState.preset)).join('')}</select></label>
        <label class="${lbl}">From<input type="date" value="${esc(from)}" onchange="rptSet('from', this.value)" class="${sel}"></label>
        <label class="${lbl}">To<input type="date" value="${esc(to)}" onchange="rptSet('to', this.value)" class="${sel}"></label>
        <label class="${lbl}">Course<select onchange="rptSet('course', this.value)" class="${sel}">${opt('ALL', 'All courses', rptState.course)}${courses.map(c => opt(c, c, rptState.course)).join('')}</select></label>
        <label class="${lbl}">Stream<select onchange="rptSet('stream', this.value)" class="${sel}">${opt('ALL', 'All streams', rptState.stream)}${streams.map(s => opt(s, s, rptState.stream)).join('')}</select></label>
        <label class="${lbl}">Coordinator<select onchange="rptSet('coord', this.value)" class="${sel}">${opt('ALL', 'Everyone', rptState.coord)}${coords.map(id => opt(id, rStaffName(id), rptState.coord)).join('')}</select></label>
        <label class="${lbl}">Team lead<select onchange="rptSet('tl', this.value)" class="${sel}">${opt('ALL', 'Everyone', rptState.tl)}${tls.map(id => opt(id, rStaffName(id), rptState.tl)).join('')}</select></label>
        <label class="${lbl}">Batch stage<select onchange="rptSet('stage', this.value)" class="${sel}">${opt('ALL', 'All stages', rptState.stage)}${BATCH_STAGES.map(s => opt(s.key, s.label, rptState.stage)).join('')}</select></label>
      </div>
      <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
        <p class="text-slate-600"><b class="text-slate-800">${cur.icon} ${esc(cur.label)}</b> · <span id="rpt-filter-text">${esc(rFilterText())}</span></p>
        <button type="button" onclick="rptReset()" class="font-semibold text-blue-800 hover:underline rpt-noprint">Reset filters</button>
      </div>
      <div id="rpt-body" class="space-y-4"><p class="text-sm text-slate-500">Working out the figures…</p></div>
    </div>`;
  try {
    const res = await RPT_BUILDERS[rptState.report]();
    if (ticket !== __rptRender) return;   // a newer render started
    document.getElementById('rpt-body').innerHTML = res.html;
  } catch (e) {
    console.error(e);
    document.getElementById('rpt-body').innerHTML = `<p class="text-sm text-red-700">Could not build this report: ${esc(e.message)}</p>`;
  }
}

function rFileStamp() { const [f, t] = rRange(); return `${fmtDMY(f)}_to_${fmtDMY(t)}`; }

async function rptDownloadCsv() {
  if (!can('reports', 'export')) return;
  const res = await RPT_BUILDERS[rptState.report]();
  const sheet = res.sheets[0];
  const head = [[`StudyMEDIC — ${RPT_LIST.find(r => r.key === rptState.report).label}`], [rFilterText()], [`Generated ${fmtDMYTime(new Date())} by ${currentUser.full_name}`], []];
  downloadCsv(`StudyMEDIC_${sheet.name.replace(/\s+/g, '-')}_${rFileStamp()}.csv`, [...head, sheet.cols, ...sheet.rows]);
}

// Excel: loads the SheetJS library on first use, then writes one sheet per report table.
function rLoadXlsx() {
  if (window.XLSX) return Promise.resolve(window.XLSX);
  return new Promise((ok, fail) => {
    const s = document.createElement('script');
    s.src = 'https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js';
    s.onload = () => window.XLSX ? ok(window.XLSX) : fail(new Error('Excel library did not load'));
    s.onerror = () => fail(new Error('Could not load the Excel library. Check the internet connection, or use CSV.'));
    document.head.appendChild(s);
  });
}
async function rptDownloadExcel() {
  if (!can('reports', 'export')) return;
  let XLSX;
  try { XLSX = await rLoadXlsx(); } catch (e) { alert(e.message); return; }
  const wb = XLSX.utils.book_new();
  const about = [['StudyMEDIC — Management Report'], [], ['Generated', fmtDMYTime(new Date())], ['Generated by', `${currentUser.full_name} (${currentUser.user_id})`],
    ...rFilterText().split(' · ').map(p => { const i = p.indexOf(': '); return [p.slice(0, i), p.slice(i + 2)]; }),
    [], ['Sheets'], ...RPT_LIST.map(r => [r.label])];
  const aws = XLSX.utils.aoa_to_sheet(about); aws['!cols'] = [{ wch: 26 }, { wch: 60 }];
  XLSX.utils.book_append_sheet(wb, aws, 'About');
  const used = new Set(['About']);
  for (const r of RPT_LIST) {
    const res = await RPT_BUILDERS[r.key]();
    res.sheets.forEach(sh => {
      let name = sh.name.slice(0, 31); while (used.has(name)) name = name.slice(0, 29) + '_' + used.size;
      used.add(name);
      // Dates go in as real Excel dates shown as DD-MMM-YYYY, so they still sort and filter correctly.
      const xrows = sh.rows.map(row => row.map(v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(v + 'T00:00:00') : v));
      const ws = XLSX.utils.aoa_to_sheet([sh.cols, ...xrows], { cellDates: true, dateNF: 'dd-mmm-yyyy' });
      ws['!cols'] = sh.cols.map((c, i) => ({ wch: Math.min(48, Math.max(String(c).length, ...sh.rows.slice(0, 200).map(row => String(row[i] ?? '').length)) + 2) }));
      if (sh.rows.length) ws['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: sh.rows.length, c: sh.cols.length - 1 } }) };
      ws['!freeze'] = { xSplit: 0, ySplit: 1 };
      XLSX.utils.book_append_sheet(wb, ws, name);
    });
  }
  XLSX.writeFile(wb, `StudyMEDIC_Management-Report_${rFileStamp()}.xlsx`);
}

// Print / PDF: prints only the report, always in light colours.
function rptPrint() {
  const wasDark = document.body.classList.contains('theme-prime');
  document.body.classList.add('rpt-printing');
  if (wasDark) document.body.classList.remove('theme-prime');
  const restore = () => { document.body.classList.remove('rpt-printing'); if (wasDark) document.body.classList.add('theme-prime'); window.removeEventListener('afterprint', restore); };
  window.addEventListener('afterprint', restore);
  setTimeout(() => { window.print(); setTimeout(restore, 500); }, 50);
}
