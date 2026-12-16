// StudyMEDIC Course Calendar — "Course Schedule & Academic Calendar" download for one batch
// Layout follows the user's sample (sample_template_for_Course_calender.pdf):
//   gold label + batch title, Batch ID / Total Sessions / Standard Time / Downloaded On (top right),
//   info box (Course Start / End / Exam Date, Course Director / Coordinator / Team Lead),
//   session table (SL#, Month, Date, Time, Session, Session Name / Topics, Mentor, Mentor Status, Session Status),
//   status legend, and a footer with the title, download date and page numbers.
// PDF is made with jsPDF + AutoTable, Excel with ExcelJS; both libraries load from a CDN on first use.

const CC_LIBS = {
  jspdf: 'https://cdn.jsdelivr.net/npm/jspdf@2.5.1/dist/jspdf.umd.min.js',
  autotable: 'https://cdn.jsdelivr.net/npm/jspdf-autotable@3.8.2/dist/jspdf.plugin.autotable.min.js',
  exceljs: 'https://cdn.jsdelivr.net/npm/exceljs@4.4.0/dist/exceljs.min.js'
};
const CC_NAVY = '#1c3a6e', CC_GOLD = '#b8860b', CC_BOX = '#f3f6fb', CC_ALT = '#f6f8fb', CC_LINE = '#d6dce6';
const CC_MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const CC_SESSION_STATUSES = ['Completed', 'Scheduled', 'Rescheduled', 'Postponed', 'Not done', 'Cancelled'];

function ccLoad(url, ready) {
  if (ready()) return Promise.resolve();
  return new Promise((ok, fail) => {
    const s = document.createElement('script');
    s.src = url;
    s.onload = () => ready() ? ok() : fail(new Error('Library did not load'));
    s.onerror = () => fail(new Error('Could not load the download library. Check the internet connection and try again.'));
    document.head.appendChild(s);
  });
}

// ---------- formatting ----------
const ccD = s => { if (!s) return '-'; const [y, m, d] = s.split('-'); return `${d}-${CC_MON[+m - 1]}-${y}`; };        // 09-Oct-2026
const ccDs = s => { const [y, m, d] = s.split('-'); return `${d}-${CC_MON[+m - 1]}-${y.slice(2)}`; };                // 09-Oct-26
const ccMonth = s => { const [y, m] = s.split('-'); return `${CC_MON[+m - 1]} ${y}`; };                               // Oct 2026
const ccTime = s => `${String(s.start_time).slice(0, 5)} ${s.timezone || 'IST'}`;
const ccNow = () => { const d = new Date(); return `${ccD(localDateStr(d))} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
// "6Months" → "6 Months", "ExamPreparationCourse" → "Exam Preparation Course"
const ccWords = t => String(t || '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/(\d)([A-Za-z])/g, '$1 $2').replace(/_/g, ' ').trim();

function ccTitle(b) {
  const stream = String(b.stream_name || '');
  const start = stream.toLowerCase().startsWith(String(b.course_name || '').toLowerCase()) ? stream : `${b.course_name} ${stream}`;
  const parts = [start, ccWords(b.duration), [b.intake_month, b.intake_year].filter(Boolean).join(' ')].filter(Boolean);
  return parts.join(' ').replace(/\s+/g, ' ').trim() || ccWords(b.batch_name);
}

// Mentor Status (has the mentor confirmed?) and Session Status (what happened to the session?)
function ccMentorStatus(s) {
  if (s.confirmation_status === 'Cancelled') return '-';
  if (s.is_tbc || !(s.mentor_ids || []).length) return 'TBC';
  if (s.confirmation_status === 'Postponed') return 'Pending';   // mentor must re-confirm for the new date
  if (['Confirmed', 'Not done'].includes(s.confirmation_status)) return 'Confirmed';
  if (s.confirmation_status === 'Pending') return 'Pending';
  if (s.confirmation_status === 'Newly added Module') return 'New module';
  return 'TBC';
}
function ccSessionStatus(s) {
  if (s.confirmation_status === 'Cancelled') return 'Cancelled';
  if (s.confirmation_status === 'Postponed') return 'Postponed';
  if (s.confirmation_status === 'Not done') return 'Not done';
  if (s.is_completed) return 'Completed';
  const end = sessionUtcRange(s.session_date, s.start_time, s.end_time, s.timezone)[1] * 60000;   // minutes → ms
  if (end <= Date.now()) return 'Completed';
  if (/Rescheduled from/i.test(s.remarks || '')) return 'Rescheduled';
  return 'Scheduled';
}

function ccBuild(batchId) {
  const b = allBatchesCache.find(x => x.id === batchId) || (typeof activeBatch !== 'undefined' && activeBatch && activeBatch.id === batchId ? activeBatch : null);
  if (!b) throw new Error('Batch not found. Please reload the page.');
  // Own sessions plus, for a clubbed batch, the main batch's sessions from the join date (renumbered from Session 1).
  const sessions = effectiveBatchSessions(b);
  const isIntro = s => /intro/i.test(`${s._no || s.session_no || ''}`);
  const intros = sessions.filter(isIntro).length;
  const regular = sessions.length - intros;
  // Standard time: the most common start time of regular sessions; intro time shown if different.
  const commonTime = list => { const c = new Map(); list.forEach(s => { const k = ccTime(s); c.set(k, (c.get(k) || 0) + 1); });
    return [...c.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || ''; };
  const std = commonTime(sessions.filter(s => !isIntro(s)) .filter(s => !isOffSession(s))) || commonTime(sessions);
  const introT = commonTime(sessions.filter(isIntro));
  const stdTime = std ? (introT && introT !== std ? `${std} (Intro: ${introT})` : std) : '-';
  const total = sessions.length ? `${sessions.length}${intros ? ` (Intro${intros > 1 ? 's ' + intros : ''} + ${regular} Session${regular === 1 ? '' : 's'})` : ''}` : '0';
  // Exam date: the batch's "Exam Date" key date (next upcoming, else the latest).
  const today = localDateStr();
  const exams = (keyDatesCache || []).filter(k => keyDateAppliesTo(k, b) && /exam\s*date/i.test(k.label)).sort((x, y) => x.event_date.localeCompare(y.event_date));
  const exam = exams.find(k => k.event_date >= today) || exams[exams.length - 1];
  // Course director(s): active mentors with the "Course Director" role in this course/stream (not Assistant).
  const directors = [...new Set(allMentorsCache.filter(m => m.is_active && m.courses?.[1] === `${b.course_name} :: ${b.stream_name}`
    && /course director/i.test(m.designation || '') && !/asst|assistant/i.test(m.designation || '')).map(m => m.name))];
  const staff = id => { if (!id) return '-'; const u = (staffCache || []).find(x => x.user_id === id); return u ? u.full_name : id; };
  const zones = new Set(sessions.map(s => s.timezone || 'IST'));
  const rows = sessions.map((s, i) => [String(i + 1), ccMonth(s.session_date), ccDs(s.session_date), ccTime(s), s._no || s.session_no || '-', s.session_name || '-',
    s.is_tbc ? 'TBC' : ((s.mentor_ids || []).map(id => (allMentorsCache.find(m => m.id === id) || {}).name || 'Mentor').join(', ') || 'TBC'),
    ccMentorStatus(s), ccSessionStatus(s)]);
  return {
    b, title: ccTitle(b), rows, downloaded: ccNow(),
    meta: { batchId: b.batch_code || '-', total, stdTime, start: ccD(b.start_date), end: ccD(b.end_date), exam: exam ? ccD(exam.event_date) : '-',
            director: directors.join(', ') || '-', coordinator: staff(b.coordinator_id), teamLead: staff(b.team_lead_id) },
    timingNote: (zones.size === 1 ? `All timings are in ${[...zones][0]}.` : 'Timings are shown in each session\'s time zone.') +
      (clubParentOf(b) ? ` Clubbed with ${clubParentOf(b).batch_code || clubParentOf(b).batch_name} from ${(js => js ? `${js.session_no} (${ccD(js.session_date)})` : ccD(clubJoinDate(b)))(clubJoinSession(b, allSessionsCache))}.` : ''),
    fileBase: `Course-Calendar_${(b.batch_code || 'batch')}_${ccTitle(b).replace(/[^A-Za-z0-9]+/g, '-')}`.replace(/-+$/, '')
  };
}

async function ccLogoDataUrl() {
  try {
    const r = await fetch('/icons/logo-header.png');
    const blob = await r.blob();
    return await new Promise(ok => { const fr = new FileReader(); fr.onload = () => ok(fr.result); fr.readAsDataURL(blob); });
  } catch (e) { return null; }
}
function ccBusy(on, what) {
  let t = document.getElementById('cc-busy');
  if (!t) { t = document.createElement('div'); t.id = 'cc-busy'; t.setAttribute('role', 'status');
    t.className = 'fixed left-1/2 -translate-x-1/2 bottom-20 md:bottom-6 z-[60] bg-blue-900 text-white text-sm font-semibold px-4 py-2.5 rounded-lg shadow-lg';
    document.body.appendChild(t); }
  t.textContent = what || '';
  t.classList.toggle('hidden', !on);
}

// ====================== PDF ======================
async function downloadCourseCalendarPdf(batchId) {
  if (!can('batches', 'export')) return alert('You do not have permission to download course calendars.');
  let d;
  try { d = ccBuild(batchId); } catch (e) { return alert(e.message); }
  ccBusy(true, 'Preparing the PDF…');
  try {
    await ccLoad(CC_LIBS.jspdf, () => window.jspdf && window.jspdf.jsPDF);
    await ccLoad(CC_LIBS.autotable, () => window.jspdf && window.jspdf.jsPDF && window.jspdf.jsPDF.API && window.jspdf.jsPDF.API.autoTable);
  } catch (e) { ccBusy(false); return alert(e.message); }
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'portrait' });
  const W = 210, M = 12;
  const logo = await ccLogoDataUrl();
  if (logo) doc.addImage(logo, 'PNG', M, 10, 31, 10);
  doc.setFont('helvetica', 'bold'); doc.setFontSize(8.5); doc.setTextColor(CC_GOLD);
  doc.text('COURSE SCHEDULE & ACADEMIC CALENDAR', M, 27);
  doc.setFontSize(17); doc.setTextColor(CC_NAVY);
  const titleLines = doc.splitTextToSize(d.title, 112);
  doc.text(titleLines.slice(0, 2), M, 34.5);
  // Right-hand block: bold label + value, right-aligned.
  const right = [['Batch ID: ', d.meta.batchId], ['Total Sessions: ', d.meta.total], ['Standard Time: ', d.meta.stdTime], ['Downloaded On: ', d.downloaded]];
  doc.setFontSize(8.5);
  right.forEach(([l, v], i) => {
    const y = 13 + i * 5.2;
    doc.setFont('helvetica', 'normal'); doc.setTextColor('#333333');
    const vw = doc.getTextWidth(v);
    doc.text(v, W - M, y, { align: 'right' });
    doc.setFont('helvetica', 'bold'); doc.setTextColor('#111111');
    doc.text(l, W - M - vw, y, { align: 'right' });
  });
  // Info box
  const boxY = titleLines.length > 1 ? 47 : 41;
  doc.setFillColor(CC_BOX); doc.rect(M, boxY, W - 2 * M, 14, 'F');
  doc.setFillColor(CC_NAVY); doc.rect(M, boxY, 1.2, 14, 'F');
  const cell = (label, value, x, y, maxW, align) => {
    doc.setFontSize(8); doc.setFont('helvetica', 'bold'); doc.setTextColor(CC_NAVY);
    const lw = doc.getTextWidth(label);
    doc.setFont('helvetica', 'normal'); doc.setTextColor('#333333');
    let v = String(value); while (doc.getTextWidth(v) > maxW - lw && v.length > 3) v = v.slice(0, -2);
    if (v !== String(value)) v = v.slice(0, -1) + '...';
    const vw = doc.getTextWidth(v);
    const x0 = align === 'right' ? x - lw - vw : x;
    doc.setFont('helvetica', 'bold'); doc.setTextColor(CC_NAVY); doc.text(label, x0, y);
    doc.setFont('helvetica', 'normal'); doc.setTextColor('#333333'); doc.text(v, x0 + lw, y);
  };
  cell('Course Start Date: ', d.meta.start, M + 4, boxY + 5.5, 60);
  cell('Course End Date: ', d.meta.end, 80, boxY + 5.5, 58);
  cell('Exam Date: ', d.meta.exam, W - M - 3, boxY + 5.5, 52, 'right');
  cell('Course Director: ', d.meta.director, M + 4, boxY + 10.8, 64);
  cell('Course Coordinator: ', d.meta.coordinator, 80, boxY + 10.8, 64);
  cell('Team Lead: ', d.meta.teamLead, W - M - 3, boxY + 10.8, 50, 'right');

  const statusColor = v => ({ Completed: '#0b7a2a', Cancelled: '#c0392b', Rescheduled: '#a05a00', Postponed: '#8a4b08', 'Not done': '#7d3c98', TBC: '#a05a00', Pending: '#a05a00' })[v];
  doc.autoTable({
    startY: boxY + 19,
    margin: { left: M, right: M, top: 14, bottom: 16 },
    head: [['SL#', 'Month', 'Date', 'Time', 'Session', 'Session Name / Topics', 'Mentor', 'Mentor Status', 'Session Status']],
    body: d.rows.length ? d.rows : [['', '', '', '', '', 'No sessions scheduled yet.', '', '', '']],
    theme: 'grid',
    styles: { font: 'helvetica', fontSize: 7.8, cellPadding: 1.8, textColor: '#222222', lineColor: CC_LINE, lineWidth: 0.15, valign: 'top', overflow: 'linebreak' },
    headStyles: { fillColor: CC_NAVY, textColor: '#ffffff', fontStyle: 'bold', halign: 'center', valign: 'middle', fontSize: 8 },
    alternateRowStyles: { fillColor: CC_ALT },
    columnStyles: {
      0: { cellWidth: 9, halign: 'center', fontStyle: 'bold' }, 1: { cellWidth: 15, halign: 'center' }, 2: { cellWidth: 17, halign: 'center', fontStyle: 'bold' },
      3: { cellWidth: 17, halign: 'center' }, 4: { cellWidth: 17, halign: 'center', fontStyle: 'bold' }, 5: { cellWidth: 'auto' },
      6: { cellWidth: 22 }, 7: { cellWidth: 17, halign: 'center', fontStyle: 'bold' }, 8: { cellWidth: 22, halign: 'center' }
    },
    didParseCell: data => {
      if (data.section === 'body' && (data.column.index === 7 || data.column.index === 8)) {
        const c = statusColor(data.cell.raw); if (c) data.cell.styles.textColor = c;
        if (data.column.index === 8 && data.cell.raw !== 'Scheduled') data.cell.styles.fontStyle = 'bold';
      }
    },
    didDrawPage: () => {
      const H = doc.internal.pageSize.getHeight();
      doc.setDrawColor(CC_LINE); doc.setLineWidth(0.2); doc.line(M, H - 11, W - M, H - 11);
      doc.setFontSize(7.5); doc.setFont('helvetica', 'normal'); doc.setTextColor('#666666');
      doc.text(`${d.title} - Course Calendar | Downloaded: ${d.downloaded}`, M, H - 7);
      doc.text(`Page ${doc.internal.getCurrentPageInfo().pageNumber} of {total_pages}`, W - M, H - 7, { align: 'right' });
    }
  });
  // Legend under the table
  let y = doc.lastAutoTable.finalY + 6;
  if (y > doc.internal.pageSize.getHeight() - 20) { doc.addPage(); y = 20; }
  doc.setDrawColor(CC_LINE); doc.line(M, y - 3, W - M, y - 3);
  doc.setFontSize(8); doc.setFont('helvetica', 'bold'); doc.setTextColor('#333333');
  doc.text('Session Statuses: ', M, y);
  const legendX = M + doc.getTextWidth('Session Statuses: ') + 0.8;   // measured in bold, before switching font
  doc.setFont('helvetica', 'normal');
  doc.text(CC_SESSION_STATUSES.join(' | '), legendX, y);
  doc.text(d.timingNote, W - M, y, { align: 'right' });
  doc.setFontSize(7); doc.setTextColor('#777777');
  doc.text('Mentor Status: Confirmed | Pending | TBC (mentor not yet assigned or confirmed)', M, y + 4.5);
  if (typeof doc.putTotalPages === 'function') doc.putTotalPages('{total_pages}');
  doc.save(`${d.fileBase}.pdf`);
  ccBusy(false);
}

// ====================== Excel ======================
async function downloadCourseCalendarExcel(batchId) {
  if (!can('batches', 'export')) return alert('You do not have permission to download course calendars.');
  let d;
  try { d = ccBuild(batchId); } catch (e) { return alert(e.message); }
  ccBusy(true, 'Preparing the Excel file…');
  try { await ccLoad(CC_LIBS.exceljs, () => window.ExcelJS); } catch (e) { ccBusy(false); return alert(e.message); }
  const wb = new ExcelJS.Workbook();
  wb.creator = 'StudyMEDIC Course Calendar';
  wb.created = new Date();
  const ws = wb.addWorksheet('Course Calendar', {
    pageSetup: { paperSize: 9, orientation: 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 0, margins: { left: 0.4, right: 0.4, top: 0.5, bottom: 0.6, header: 0.2, footer: 0.3 }, printTitlesRow: '11:11' },
    headerFooter: { oddFooter: `&L&8${d.title.replace(/&/g, '&&')} - Course Calendar | Downloaded: ${d.downloaded}&R&8Page &P of &N` },
    views: [{ state: 'frozen', ySplit: 11, showGridLines: false }]
  });
  ws.columns = [{ width: 6 }, { width: 10 }, { width: 11 }, { width: 11 }, { width: 11 }, { width: 46 }, { width: 20 }, { width: 13 }, { width: 13 }];
  const navy = 'FF1C3A6E', gold = 'FFB8860B', box = 'FFF3F6FB', alt = 'FFF6F8FB', line = 'FFD6DCE6';
  const thin = { style: 'thin', color: { argb: line } };
  // Logo (rows 1–3, left)
  const logo = await ccLogoDataUrl();
  if (logo) { const id = wb.addImage({ base64: logo, extension: 'png' }); ws.addImage(id, { tl: { col: 0, row: 0.2 }, ext: { width: 150, height: 48 } }); }
  [1, 2, 3, 4].forEach(r => ws.getRow(r).height = 15);
  ws.getRow(5).height = 16; ws.getRow(6).height = 26;
  ws.mergeCells('A5:F5'); Object.assign(ws.getCell('A5'), { value: 'COURSE SCHEDULE & ACADEMIC CALENDAR' });
  ws.getCell('A5').font = { bold: true, size: 9, color: { argb: gold } };
  ws.mergeCells('A6:F6'); ws.getCell('A6').value = d.title;
  ws.getCell('A6').font = { bold: true, size: 17, color: { argb: navy } }; ws.getCell('A6').alignment = { vertical: 'middle' };
  // Right-hand block (rows 1–4): label in G, value in H:I
  [['Batch ID:', d.meta.batchId], ['Total Sessions:', d.meta.total], ['Standard Time:', d.meta.stdTime], ['Downloaded On:', d.downloaded]].forEach(([l, v], i) => {
    const r = i + 1;
    ws.getCell(`G${r}`).value = l; ws.getCell(`G${r}`).font = { bold: true, size: 9 }; ws.getCell(`G${r}`).alignment = { horizontal: 'right' };
    ws.mergeCells(`H${r}:I${r}`); ws.getCell(`H${r}`).value = v; ws.getCell(`H${r}`).font = { size: 9 }; ws.getCell(`H${r}`).alignment = { horizontal: 'left' };
  });
  // Info box (rows 8–9)
  const info = [[['A8:C8', 'Course Start Date: ', d.meta.start], ['D8:F8', 'Course End Date: ', d.meta.end], ['G8:I8', 'Exam Date: ', d.meta.exam]],
                [['A9:C9', 'Course Director: ', d.meta.director], ['D9:F9', 'Course Coordinator: ', d.meta.coordinator], ['G9:I9', 'Team Lead: ', d.meta.teamLead]]];
  info.forEach((row, ri) => {
    ws.getRow(8 + ri).height = 18;
    row.forEach(([range, l, v], ci) => {
      ws.mergeCells(range);
      const c = ws.getCell(range.split(':')[0]);
      c.value = { richText: [{ text: l, font: { bold: true, size: 9, color: { argb: navy } } }, { text: v, font: { size: 9, color: { argb: 'FF333333' } } }] };
      c.alignment = { vertical: 'middle', horizontal: ci === 2 ? 'right' : 'left', indent: ci === 0 ? 1 : 0, wrapText: true };
      c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: box } };
    });
    ws.getCell(`A${8 + ri}`).border = { left: { style: 'thick', color: { argb: navy } } };
  });
  // Table
  const head = ws.getRow(11);
  head.values = ['SL#', 'Month', 'Date', 'Time', 'Session', 'Session Name / Topics', 'Mentor', 'Mentor Status', 'Session Status'];
  head.height = 30;
  head.eachCell(c => {
    c.font = { bold: true, size: 9, color: { argb: 'FFFFFFFF' } };
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: navy } };
    c.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    c.border = { top: thin, bottom: thin, left: thin, right: thin };
  });
  const colour = { Completed: 'FF0B7A2A', Cancelled: 'FFC0392B', Rescheduled: 'FFA05A00', Postponed: 'FF8A4B08', 'Not done': 'FF7D3C98', TBC: 'FFA05A00', Pending: 'FFA05A00' };
  const rows = d.rows.length ? d.rows : [['', '', '', '', '', 'No sessions scheduled yet.', '', '', '']];
  rows.forEach((r, i) => {
    const row = ws.getRow(12 + i);
    row.values = r.map((v, k) => k === 0 && v ? Number(v) : v);
    const lines = Math.max(1, Math.ceil(String(r[5]).length / 48), Math.ceil(String(r[6]).length / 20));
    row.height = Math.max(18, lines * 13);
    row.eachCell({ includeEmpty: true }, (c, col) => {
      c.font = { size: 9, bold: [1, 3, 5, 8].includes(col), color: { argb: (col >= 8 && colour[c.value]) || 'FF222222' } };
      c.alignment = { vertical: 'top', horizontal: col === 6 || col === 7 ? 'left' : 'center', wrapText: true };
      c.border = { top: thin, bottom: thin, left: thin, right: thin };
      if (i % 2 === 1) c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: alt } };
    });
  });
  const lr = 12 + rows.length + 1;
  ws.mergeCells(`A${lr}:F${lr}`);
  ws.getCell(`A${lr}`).value = { richText: [{ text: 'Session Statuses: ', font: { bold: true, size: 9 } }, { text: CC_SESSION_STATUSES.join(' | '), font: { size: 9 } }] };
  ws.mergeCells(`G${lr}:I${lr}`); ws.getCell(`G${lr}`).value = d.timingNote; ws.getCell(`G${lr}`).font = { size: 9 }; ws.getCell(`G${lr}`).alignment = { horizontal: 'right' };
  ws.mergeCells(`A${lr + 1}:I${lr + 1}`); ws.getCell(`A${lr + 1}`).value = 'Mentor Status: Confirmed | Pending | TBC (mentor not yet assigned or confirmed)';
  ws.getCell(`A${lr + 1}`).font = { size: 8, color: { argb: 'FF777777' } };
  ws.getRow(lr).getCell(1).border = { top: thin };

  const buf = await wb.xlsx.writeBuffer();
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  a.download = `${d.fileBase}.xlsx`;
  document.body.appendChild(a); a.click(); a.remove();
  ccBusy(false);
}
