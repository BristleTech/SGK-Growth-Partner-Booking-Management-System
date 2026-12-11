/**
 * Reports export (bug sheet Dec 2026): builds a PDF, Excel (.xlsx) or Word (.docx) file in the browser from the
 * reports the Admin is looking at, so the file always matches the selected dates and filters. The libraries are
 * loaded only when an export is made. The API records every export in the audit log before the file is built.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */

export type Cell = string | number | null;
export interface Table { title?: string; head: string[]; rows: Cell[][] }
export interface Section { title: string; kpis?: Array<[string, Cell]>; tables: Table[]; note?: string }
export interface ExportDoc { title: string; meta: Array<[string, string]>; sections: Section[] }
export type ExportFormat = 'PDF' | 'EXCEL' | 'WORD';

/** "10 Dec 2026, 3:17 pm" in IST, for the file header. */
export const exportedAt = () => new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });

const pctText = (v: number | null | undefined) => (v === null || v === undefined ? '—' : `${v}%`);
const hoursText = (v: number | null | undefined) => (v === null || v === undefined ? '—' : `${v} h`);

/** The same sections, numbers and labels as the Reports page. */
export function buildReportDoc(data: Record<string, any>, o: {
  from: string; to: string; cabinLabel: string; dmLabel: string; exportedBy: string; statusLabel: Record<string, string>; dmName: Record<string, string>;
}): ExportDoc {
  const b = data.bookings, u = data.utilisation, dmr = data['decision-makers'], pu = data.purposes, k = data['kyc-pipeline'];
  const ta = data.turnaround, go = data['guests-outcomes'], gp = data['gp-activity'];
  const now = exportedAt();
  const sections: Section[] = [];
  if (b) {
    sections.push({
      title: 'Bookings',
      kpis: [['Total bookings (submitted)', b.totalBookings], ['Confirmed meetings', b.confirmedMeetings], ['Completed meetings', b.completedMeetings],
        ['No-shows', b.noShows], ['No-show rate (of completed + no-show)', pctText(b.noShowRate)]],
      tables: [
        { title: 'Daily bookings (requests submitted per day)', head: ['Day', 'Requests'], rows: b.daily.map((x: any) => [x.day, x.n]) },
        { title: 'By current status', head: ['Status', 'Requests'], rows: b.byStatus.map((x: any) => [o.statusLabel[x.status] ?? x.status, x.n]) },
      ],
      note: b.definition,
    });
    sections.push({
      title: 'Cancellations, rejections, expiries',
      tables: [{ head: ['Measure', 'Count'], rows: [
        ['Cancelled (total)', b.cancelled.total], ['· by partner', b.cancelled.byPartner], ['· by SGK', b.cancelled.bySgk], ['· after confirmation', b.cancelled.afterConfirmation],
        ['Rejected (total)', b.rejected.total], ['· by leader', b.rejected.byLeader], ['· by SGK admin', b.rejected.byAdmin],
        ['Expired (total)', b.expired.total], ['· pending', b.expired.pending], ['· unanswered suggestion', b.expired.unansweredSuggestion],
      ] }],
      note: 'Counted by the date each event happened: cancellation date, rejection date, expiry date.',
    });
  }
  if (u) {
    sections.push({
      title: 'Utilisation',
      kpis: [['Actual utilisation', pctText(u.total.actualPct)], ['Actual cabin-slots', u.total.actual], ['Reserved utilisation', pctText(u.total.reservedPct)],
        ['Reserved cabin-slots', u.total.reserved], ['Available cabin-slots', u.total.available]],
      tables: [
        { title: 'By cabin', head: ['Cabin', 'Actual utilisation', 'Reserved utilisation', 'Actual', 'Reserved', 'Available cabin-slots'],
          rows: u.byCabin.map((x: any) => [x.label, pctText(x.actualPct), pctText(x.reservedPct), x.actual, x.reserved, x.available]) },
        { title: 'Slot utilisation (all cabins)', head: ['Slot', 'Time', 'Actual', 'Reserved'],
          rows: u.bySlot.map((x: any) => [x.key, `${x.start}–${x.end}`, pctText(x.actualPct), pctText(x.reservedPct)]) },
      ],
      note: u.definition,
    });
  }
  if (dmr) {
    sections.push({ title: 'Requests by decision maker', tables: [{ head: ['Decision maker', 'Requests', 'Approved', 'Not approved', 'New time suggested'],
      rows: dmr.rows.map((x: any) => [o.dmName[x.decisionMaker] ?? x.decisionMaker, x.requests, x.approved ?? '—', x.notApproved ?? '—', x.newTimeSuggested ?? '—']) }], note: dmr.definition });
  }
  if (pu) sections.push({ title: 'Requests by purpose', tables: [{ head: ['Purpose', 'Requests'], rows: pu.rows.map((x: any) => [x.label, x.requests]) }], note: pu.definition });
  if (k) {
    sections.push({ title: 'Activation / KYC pipeline', tables: [], note: k.definition,
      kpis: [['Registrations received', k.received], ['Pending activation (now)', k.current.pendingActivation], ['Active (now)', k.current.active],
        ['Rejected (now)', k.current.rejected], ['Resubmissions', k.resubmissions], ['Median days to activation', k.medianDaysToActivation ?? '—']] });
  }
  if (ta) {
    const row = (l: string, s: any): Cell[] => [l, s.notEnoughData ? 'Not enough data' : hoursText(s.medianHours), s.notEnoughData ? '—' : hoursText(s.p90Hours), s.bookings];
    sections.push({ title: 'Turnaround', note: ta.definition, tables: [{ head: ['Measure', 'Median', '90th percentile', 'Bookings'], rows: [
      row('Approval — sent to leader → leader decision', ta.approval), row('Confirmation — submitted → confirmed (all)', ta.confirmation),
      row('· No specific person: submitted → confirmed', ta.confirmationNoSpecificPerson), row('· Leader requests: leader approval → confirmed', ta.confirmationAfterLeaderApproval),
    ] }] });
  }
  if (go) {
    sections.push({ title: 'Guest meetings and outcomes', note: go.definition,
      kpis: [['Completed meetings', go.meetings], ['Guests present', go.guestsPresent], ['Distinct guests', go.distinctGuests]],
      tables: [
        { title: 'Outcomes', head: ['Outcome', 'Meetings', 'Follow-up required'], rows: go.outcomes.map((x: any) => [x.label, x.meetings, x.followUpRequired]) },
        { title: 'Follow-up owners', head: ['Follow-up owner', 'Follow-ups'], rows: go.followUpOwners.map((x: any) => [x.label, x.followUps]) },
      ] });
  }
  if (gp) {
    sections.push({ title: 'Growth Partner activity', note: gp.definition, tables: [{
      head: ['Growth Partner', 'GP ID', 'Submitted', 'Confirmed', 'Completed', 'No-shows', 'Cancelled', 'Last meeting'],
      rows: gp.partners.map((x: any) => [x.name, x.gpId, x.submitted, x.confirmed, x.completed, x.noShows, x.cancelled, x.lastMeeting ?? '—']) }] });
  }
  return {
    title: 'SGK Growth Partner Platform — Reports',
    meta: [['Date range', `${o.from} to ${o.to} (IST, inclusive)`], ['Cabin', o.cabinLabel], ['Decision maker', o.dmLabel],
      ['Note', 'Filters apply to the reports that support them.'], ['Exported by', o.exportedBy], ['Exported at', `${now} IST`],
      ['Confidential', 'SGK internal. Contains Growth Partner names. Do not share outside SGK.']],
    sections,
  };
}

export function fileName(o: { from: string; to: string; cabinLabel: string; dmLabel: string }): string {
  const part = (s: string) => s.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const extra = [o.cabinLabel !== 'All cabins' ? part(o.cabinLabel) : '', o.dmLabel !== 'All' ? part(o.dmLabel) : ''].filter(Boolean).join('_');
  return `SGK-Reports_${o.from}_to_${o.to}${extra ? `_${extra}` : ''}`;
}

function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Builds and downloads the file. Works for any ExportDoc (Reports, Audit log). */
export async function exportDocument(doc: ExportDoc, format: ExportFormat, name: string): Promise<void> {
  if (format === 'EXCEL') download(await toXlsx(doc), `${name}.xlsx`);
  else if (format === 'PDF') download(await toPdf(doc), `${name}.pdf`);
  else download(await toDocx(doc), `${name}.docx`);
}

/* ---------------- Excel (.xlsx): one sheet per report, written as standard SpreadsheetML and zipped ---------------- */

const xmlEsc = (s: string) => s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const colName = (i: number) => { let s = ''; for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; };

function sheetXml(rows: Array<{ cells: Cell[]; bold?: boolean }>): string {
  const widths: number[] = [];
  const body = rows.map((r, ri) => `<row r="${ri + 1}">${r.cells.map((c, ci) => {
    const ref = `${colName(ci)}${ri + 1}`;
    widths[ci] = Math.max(widths[ci] ?? 8, Math.min(60, String(c ?? '').length + 2));
    const st = r.bold ? ' s="1"' : '';
    if (c === null || c === '') return `<c r="${ref}"${st}/>`;
    if (typeof c === 'number' && Number.isFinite(c)) return `<c r="${ref}"${st}><v>${c}</v></c>`;
    return `<c r="${ref}" t="inlineStr"${st}><is><t xml:space="preserve">${xmlEsc(String(c))}</t></is></c>`;
  }).join('')}</row>`).join('');
  const cols = widths.length ? `<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>` : '';
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${cols}<sheetData>${body}</sheetData></worksheet>`;
}

async function toXlsx(doc: ExportDoc): Promise<Blob> {
  const { zipSync, strToU8 } = await import('fflate');
  const sheets: Array<{ name: string; xml: string }> = [];
  sheets.push({ name: 'About', xml: sheetXml([{ cells: [doc.title], bold: true }, { cells: [] }, ...doc.meta.map(([k, v]) => ({ cells: [k, v] as Cell[] }))]) });
  const used = new Set(['About']);
  for (const s of doc.sections) {
    const rows: Array<{ cells: Cell[]; bold?: boolean }> = [{ cells: [s.title], bold: true }, { cells: [] }];
    if (s.kpis?.length) { rows.push({ cells: ['Measure', 'Value'], bold: true }, ...s.kpis.map(([l, v]) => ({ cells: [l, v] }))); rows.push({ cells: [] }); }
    for (const t of s.tables) {
      if (t.title) rows.push({ cells: [t.title], bold: true });
      rows.push({ cells: t.head, bold: true }, ...t.rows.map((r) => ({ cells: r })), { cells: [] });
    }
    if (s.note) rows.push({ cells: ['How this is counted'], bold: true }, { cells: [s.note] });
    let name = s.title.replace(/[[\]:*?/\\]/g, '-').slice(0, 31);
    for (let i = 2; used.has(name); i++) name = `${name.slice(0, 28)} ${i}`;
    used.add(name);
    sheets.push({ name, xml: sheetXml(rows) });
  }
  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`),
    '_rels/.rels': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`),
    'xl/workbook.xml': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets.map((s, i) => `<sheet name="${xmlEsc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`),
    'xl/_rels/workbook.xml.rels': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`),
    'xl/styles.xml': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs></styleSheet>`),
  };
  sheets.forEach((s, i) => { files[`xl/worksheets/sheet${i + 1}.xml`] = strToU8(s.xml); });
  return new Blob([zipSync(files)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

/* ---------------- PDF: A4 landscape, a heading and tables per report ---------------- */

/** The built-in PDF font covers Western characters only: arrows become "to"; anything else it cannot draw becomes "?". */
const pdfText = (c: Cell) => String(c ?? '').replace(/→/g, 'to').replace(/[^\u0000-ÿ–—‘’“”•…€]/g, '?');

async function toPdf(doc: ExportDoc): Promise<Blob> {
  const { jsPDF } = await import('jspdf');
  const { autoTable } = await import('jspdf-autotable');
  const pdf = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4', compress: true });
  const green: [number, number, number] = [48, 76, 15];
  const width = pdf.internal.pageSize.getWidth();
  const margin = 36;
  let y = margin;
  const lastY = () => (pdf as any).lastAutoTable?.finalY ?? y;
  const ensure = (need: number) => { if (y + need > pdf.internal.pageSize.getHeight() - margin) { pdf.addPage(); y = margin; } };
  pdf.setFont('helvetica', 'bold'); pdf.setFontSize(16); pdf.setTextColor(...green); pdf.text(pdfText(doc.title), margin, y + 6); y += 20;
  autoTable(pdf, { startY: y, body: doc.meta.map(([k, v]) => [pdfText(k), pdfText(v)]), theme: 'plain', styles: { fontSize: 9, cellPadding: 2 },
    columnStyles: { 0: { fontStyle: 'bold', cellWidth: 110 } }, margin: { left: margin, right: margin } });
  y = lastY() + 14;
  for (const s of doc.sections) {
    ensure(60);
    pdf.setFont('helvetica', 'bold'); pdf.setFontSize(13); pdf.setTextColor(...green); pdf.text(pdfText(s.title), margin, y + 4); y += 12;
    if (s.kpis?.length) {
      autoTable(pdf, { startY: y, head: [['Measure', 'Value']], body: s.kpis.map(([l, v]) => [pdfText(l), pdfText(v)]), theme: 'grid',
        headStyles: { fillColor: green }, styles: { fontSize: 9 }, margin: { left: margin, right: margin }, tableWidth: 360 });
      y = lastY() + 10;
    }
    for (const t of s.tables) {
      if (t.title) { ensure(40); pdf.setFont('helvetica', 'bold'); pdf.setFontSize(10); pdf.setTextColor(40, 40, 40); pdf.text(pdfText(t.title), margin, y + 4); y += 8; }
      autoTable(pdf, { startY: y, head: [t.head.map(pdfText)], body: t.rows.map((r) => r.map(pdfText)), theme: 'grid',
        headStyles: { fillColor: green }, styles: { fontSize: 9 }, margin: { left: margin, right: margin } });
      y = lastY() + 10;
    }
    if (s.note) {
      pdf.setFont('helvetica', 'italic'); pdf.setFontSize(8); pdf.setTextColor(90, 90, 90);
      const lines = pdf.splitTextToSize(`How this is counted: ${pdfText(s.note)}`, width - margin * 2);
      ensure(lines.length * 10 + 6); pdf.text(lines, margin, y + 6); y += lines.length * 10 + 14;
    }
  }
  const pages = pdf.getNumberOfPages();
  for (let i = 1; i <= pages; i++) {
    pdf.setPage(i); pdf.setFont('helvetica', 'normal'); pdf.setFontSize(8); pdf.setTextColor(120, 120, 120);
    pdf.text(`SGK internal · Confidential · Page ${i} of ${pages}`, width - margin, pdf.internal.pageSize.getHeight() - 16, { align: 'right' });
  }
  return pdf.output('blob');
}

/* ---------------- Word (.docx) ---------------- */

async function toDocx(doc: ExportDoc): Promise<Blob> {
  const d = await import('docx');
  const { Document, Packer, Paragraph, TextRun, HeadingLevel, Table: DTable, TableRow, TableCell, WidthType, ShadingType, PageOrientation } = d;
  const cell = (c: Cell, head = false) => new TableCell({
    children: [new Paragraph({ children: [new TextRun({ text: String(c ?? ''), bold: head, color: head ? 'FFFFFF' : undefined, size: 18 })] })],
    shading: head ? { type: ShadingType.CLEAR, color: 'auto', fill: '304C0F' } : undefined,
  });
  const table = (head: string[], rows: Cell[][]) => new DTable({
    width: { size: 100, type: WidthType.PERCENTAGE },
    rows: [new TableRow({ tableHeader: true, children: head.map((h) => cell(h, true)) }), ...rows.map((r) => new TableRow({ children: r.map((c) => cell(c)) }))],
  });
  const children: any[] = [new Paragraph({ heading: HeadingLevel.TITLE, children: [new TextRun({ text: doc.title })] })];
  for (const [k, v] of doc.meta) children.push(new Paragraph({ children: [new TextRun({ text: `${k}: `, bold: true }), new TextRun({ text: v })] }));
  for (const s of doc.sections) {
    children.push(new Paragraph({ heading: HeadingLevel.HEADING_1, spacing: { before: 300 }, children: [new TextRun({ text: s.title })] }));
    if (s.kpis?.length) { children.push(table(['Measure', 'Value'], s.kpis.map(([l, v]) => [l, v]))); children.push(new Paragraph({ text: '' })); }
    for (const t of s.tables) {
      if (t.title) children.push(new Paragraph({ heading: HeadingLevel.HEADING_3, children: [new TextRun({ text: t.title })] }));
      children.push(table(t.head, t.rows));
      children.push(new Paragraph({ text: '' }));
    }
    if (s.note) children.push(new Paragraph({ children: [new TextRun({ text: `How this is counted: ${s.note}`, italics: true, size: 16, color: '5A5A5A' })] }));
  }
  const file = new Document({
    creator: 'SGK Growth Partner Platform', title: doc.title,
    sections: [{ properties: { page: { size: { orientation: PageOrientation.LANDSCAPE } } }, children }],
  });
  return Packer.toBlob(file);
}
