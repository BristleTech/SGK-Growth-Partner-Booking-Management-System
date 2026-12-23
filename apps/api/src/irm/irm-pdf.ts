import { PDFDocument, PDFFont, PDFPage, StandardFonts, rgb } from 'pdf-lib';
import { dayText } from './irm-status';

/**
 * IRM Phase 4 — payout advice and financial-year statement as PDF (PRD Phase 4 "Payout advice and financial-year
 * statement download with correct totals"). Built with pdf-lib and its standard fonts, which cannot draw the rupee sign,
 * so amounts read "Rs. 1,23,456.00".
 */
export const rs = (n: number): string => `Rs. ${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const ink = rgb(0.13, 0.13, 0.13);
const muted = rgb(0.42, 0.42, 0.42);
const brand = rgb(0.55, 0.11, 0.11);
const line = rgb(0.82, 0.82, 0.82);
/** Standard fonts are WinAnsi only: replace what they cannot draw. */
const safe = (s: string): string => s.replace(/₹/g, 'Rs. ').replace(/[–—]/g, '-').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/·/g, '|').replace(/[^\x20-\x7E\xA0-\xFF]/g, '?');

class Writer {
  page!: PDFPage;
  y = 0;
  constructor(readonly doc: PDFDocument, readonly font: PDFFont, readonly bold: PDFFont) { this.newPage(); }
  newPage() { this.page = this.doc.addPage([595.28, 841.89]); this.y = 800; }
  need(h: number) { if (this.y - h < 60) this.newPage(); }
  text(s: string, x: number, o: { size?: number; bold?: boolean; color?: ReturnType<typeof rgb>; right?: boolean } = {}) {
    const size = o.size ?? 10;
    const f = o.bold ? this.bold : this.font;
    const t = safe(s);
    this.page.drawText(t, { x: o.right ? x - f.widthOfTextAtSize(t, size) : x, y: this.y, size, font: f, color: o.color ?? ink });
  }
  down(h: number) { this.y -= h; }
  rule() { this.page.drawLine({ start: { x: 50, y: this.y }, end: { x: 545, y: this.y }, thickness: 0.6, color: line }); }
  header(title: string, sub: string) {
    this.text('Shri Gurukeshav Projects', 50, { size: 16, bold: true, color: brand });
    this.down(16);
    this.text('Investor Relations', 50, { size: 9, color: muted });
    this.down(30);
    this.text(title, 50, { size: 14, bold: true });
    this.down(15);
    this.text(sub, 50, { size: 9, color: muted });
    this.down(14);
    this.rule();
    this.down(20);
  }
  pair(k: string, v: string) {
    this.need(16);
    this.text(k, 50, { color: muted });
    this.text(v, 220);
    this.down(16);
  }
  footer(note: string) {
    for (const p of this.doc.getPages()) {
      p.drawText(safe(note), { x: 50, y: 34, size: 8, font: this.font, color: muted, maxWidth: 495, lineHeight: 10 });
    }
  }
}

async function writer() {
  const doc = await PDFDocument.create();
  const w = new Writer(doc, await doc.embedFont(StandardFonts.Helvetica), await doc.embedFont(StandardFonts.HelveticaBold));
  return { doc, w };
}

export interface AdviceData {
  id: string; investorName: string; panMasked: string; dealCode: string | null; projectName: string; rowLabel: string; yearNo: number; dueDate: string;
  gross: number; tdsPercent: number; tds: number; net: number; paidOn: string; mode: string; utr: string;
  bank: { holderName: string; accountLast4: string; ifsc: string; bankName: string }; reversed: boolean;
}

export async function advicePdf(a: AdviceData): Promise<Buffer> {
  const { doc, w } = await writer();
  doc.setTitle(`Payout advice ${a.projectName} ${a.paidOn}`);
  w.header('Payout advice', `Reference ${a.id.slice(0, 8).toUpperCase()} | made ${dayText(a.paidOn)}`);
  if (a.reversed) { w.text('This payout was reversed. It does not count.', 50, { bold: true, color: brand }); w.down(22); }
  w.pair('Investor', a.investorName);
  w.pair('PAN', a.panMasked);
  w.pair('Project', a.projectName);
  if (a.dealCode) w.pair('Investment', a.dealCode);
  w.pair('For', `${a.rowLabel}${a.rowLabel.startsWith('Year') || !a.yearNo ? '' : ` (year ${a.yearNo})`}, due ${dayText(a.dueDate)}`);
  w.down(8); w.rule(); w.down(20);
  w.pair('Gross amount', rs(a.gross));
  w.pair(`TDS (${a.tdsPercent}%)`, `- ${rs(a.tds)}`);
  w.text('Net paid', 50, { bold: true }); w.text(rs(a.net), 220, { bold: true }); w.down(24);
  w.rule(); w.down(20);
  w.pair('Paid on', dayText(a.paidOn));
  w.pair('Mode', a.mode);
  w.pair('UTR / reference', a.utr);
  w.pair('To account', `${a.bank.holderName} | ${a.bank.bankName} | XXXX${a.bank.accountLast4} | ${a.bank.ifsc}`);
  w.footer('TDS is deposited against your PAN and appears in Form 26AS. This advice is computer-made and needs no signature. Questions: SGK Investor desk.');
  return Buffer.from(await doc.save());
}

export interface StatementData {
  fy: string; from: string; to: string; investorName: string; panMasked: string; madeOn: string;
  holdings: Array<{
    projectName: string; dealCode: string | null; sharePercent: number; committed: number;
    payments: Array<{ on: string; label: string; amount: number }>;
    payouts: Array<{ on: string; label: string; gross: number; tds: number; net: number; utr: string }>;
  }>;
}

export function statementTotals(s: StatementData) {
  const paid = s.holdings.reduce((t, h) => t + h.payments.reduce((a, p) => a + p.amount, 0), 0);
  const gross = s.holdings.reduce((t, h) => t + h.payouts.reduce((a, p) => a + p.gross, 0), 0);
  const tds = s.holdings.reduce((t, h) => t + h.payouts.reduce((a, p) => a + p.tds, 0), 0);
  const net = s.holdings.reduce((t, h) => t + h.payouts.reduce((a, p) => a + p.net, 0), 0);
  const r = (n: number) => Math.round(n * 100) / 100;
  return { paid: r(paid), gross: r(gross), tds: r(tds), net: r(net) };
}

export async function statementPdf(s: StatementData): Promise<Buffer> {
  const { doc, w } = await writer();
  doc.setTitle(`SGK statement FY ${s.fy}`);
  w.header(`Statement for financial year ${s.fy}`, `${dayText(s.from)} to ${dayText(s.to)} | made ${dayText(s.madeOn)}`);
  w.pair('Investor', s.investorName);
  w.pair('PAN', s.panMasked);
  const t = statementTotals(s);
  w.down(6);
  w.pair('You paid SGK', rs(t.paid));
  w.pair('Returns (gross)', rs(t.gross));
  w.pair('TDS deducted', rs(t.tds));
  w.text('Returns received (net)', 50, { bold: true }); w.text(rs(t.net), 220, { bold: true }); w.down(22);
  for (const h of s.holdings) {
    w.need(70);
    w.rule(); w.down(18);
    w.text(h.projectName, 50, { size: 12, bold: true });
    w.text(`${h.dealCode ?? ''} | share ${h.sharePercent}% | committed ${rs(h.committed)}`, 545, { size: 9, color: muted, right: true });
    w.down(20);
    w.text('Payments you made', 50, { bold: true }); w.down(14);
    if (!h.payments.length) { w.text('None in this year', 60, { color: muted }); w.down(14); }
    for (const p of h.payments) { w.need(14); w.text(dayText(p.on), 60); w.text(p.label, 160); w.text(rs(p.amount), 545, { right: true }); w.down(14); }
    w.down(6);
    w.text('Returns paid to you', 50, { bold: true });
    w.text('Gross', 380, { size: 8, color: muted, right: true }); w.text('TDS', 460, { size: 8, color: muted, right: true }); w.text('Net', 545, { size: 8, color: muted, right: true });
    w.down(14);
    if (!h.payouts.length) { w.text('None in this year', 60, { color: muted }); w.down(14); }
    for (const p of h.payouts) {
      w.need(14);
      w.text(dayText(p.on), 60); w.text(p.label, 160);
      w.text(rs(p.gross), 380, { right: true }); w.text(rs(p.tds), 460, { right: true }); w.text(rs(p.net), 545, { right: true });
      w.down(14);
    }
    w.down(10);
  }
  w.footer('Amounts are as recorded by SGK on the dates shown. TDS is deposited against your PAN; check Form 26AS. Computer-made statement, no signature needed.');
  return Buffer.from(await doc.save());
}

/** "2026-27" → 1 Apr 2026 to 31 Mar 2027; null if not a valid financial year. */
export function fyRange(fy: string): { from: string; to: string } | null {
  const m = /^(\d{4})-(\d{2})$/.exec(fy);
  if (!m) return null;
  const y = Number(m[1]);
  if ((y + 1) % 100 !== Number(m[2]) || y < 2015 || y > 2100) return null;
  return { from: `${y}-04-01`, to: `${y + 1}-03-31` };
}

/** The financial year a day falls in ("2026-27"). */
export function fyOf(day: string): string {
  const [y, m] = day.split('-').map(Number);
  const start = m >= 4 ? y : y - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}
