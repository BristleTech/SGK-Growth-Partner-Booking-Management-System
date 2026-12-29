/**
 * The "Export" of a completed PRM deal (staff deal screen, once the deal is Closed or Commission paid): every part of the
 * deal in one file — summary, land or investment, people, KYC status, legal checklist, physical steps, money, commission,
 * landowner payments and the history. Same PDF / Excel / Word helper as the reports.
 * Never in the file: Aadhaar images or numbers, full PAN or bank account numbers (shown masked), file contents.
 */
import { EVENT_LABEL, FILE_LABEL, KYC_LABEL, KycItem, LEGAL_LABEL, StaffDealFull, unitLabel } from './prm-gpl';
import { PAY_STATUS_LABEL, PURPOSE_LABEL, fmtDay } from './prm-closing';
import { fmtDate } from './labels';
import { Cell, ExportDoc, Section, exportedAt } from './report-export';

const KYC_WORD: Record<string, string> = { VERIFIED: 'Verified', REJECTED: 'Rejected', PENDING: 'To check', MISSING: 'Missing' };
const MONEY_KIND: Record<string, string> = {
  ADVANCE: 'Advance', STAGE_PAYMENT: 'Investor phase payment', COMMISSION_PAYOUT: 'Commission payout', RETURN_PAYOUT: 'Return paid', LANDOWNER_PAYOUT: 'Landowner payment',
};
const maskPan = (p: string | null | undefined) => (p ? `XXXXXX${p.slice(-4)}` : '—');
/** "Rs 12,34,567": the PDF font has no ₹ sign, so the export writes Rs everywhere (same in Excel and Word). */
const money = (n: number | null | undefined) => (n === null || n === undefined ? '—' : `Rs ${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`);
const day = (d: string | null | undefined) => (d ? fmtDay(d.slice(0, 10)) : '—');

/** Deals that can be exported: closed, with or without all commission paid. */
export const EXPORTABLE = ['CLOSED', 'COMMISSION_PAID'];

export function buildDealExport(d: StaffDealFull, exportedBy: string): ExportDoc {
  const gpi = d.dealType === 'GPI';
  const sections: Section[] = [];

  sections.push({
    title: 'Summary',
    kpis: [
      ['Deal', d.dealCode], ['Type', gpi ? 'Investment (GPI)' : 'Land deal (GPL)'], ['Name', d.title], ['Status', d.statusLabel],
      ['Growth Partner', `${d.partner.name}${d.partner.gpId ? ` (${d.partner.gpId})` : ''}`], ['Partner mobile', d.partner.mobile], ['Partner email', d.partner.email],
      ['Sent to SGK', d.submittedAt ? fmtDate(d.submittedAt) : '—'], ['Go-ahead', d.goAhead ? fmtDate(d.goAhead.at) : '—'],
      ['Confirmed by partner', d.goAhead?.confirmedAt ? fmtDate(d.goAhead.confirmedAt) : '—'], ['Closed', d.closedAt ? fmtDate(d.closedAt) : '—'],
      [gpi ? 'Investment amount' : 'Final land price', money(d.finalAmount)], ...(gpi ? [] : [['Accepted price', money(d.acceptedPrice ?? null)] as [string, Cell]]),
      ['Account entry ref', d.accountEntryRef ?? '—'],
    ],
    tables: [],
  });

  if (!gpi) {
    const l = d.land;
    sections.push({
      title: 'Land',
      kpis: [
        ['Project stage', l.projectStage ?? '—'], ['Size', l.sizeValue ? `${l.sizeValue} ${unitLabel(l.sizeUnit)}` : '—'], ['Asking price', money(l.askingPrice)],
        ['Government value', money(l.govtValue)], ['Deal type', l.dealKind ?? '—'], ['Address', l.address ?? '—'], ['Survey details', l.surveyDetails ?? '—'],
        ['Location', l.latitude !== null && l.longitude !== null ? `${l.latitude}, ${l.longitude}` : '—'],
      ],
      tables: [],
    });
    sections.push({
      title: 'Landowner',
      kpis: [['Name', d.owner.name ?? '—'], ['Mobile', d.owner.mobile ?? '—'], ['Email', d.owner.email ?? '—'], ['PAN', maskPan(d.owner.panNumber)],
        ['Price accepted by email code', d.price?.landownerAcceptedAt ? fmtDate(d.price.landownerAcceptedAt) : '—']],
      tables: [{ title: 'Owner KYC', head: ['Item', 'Status', 'Checked by', 'Note'],
        rows: (Object.keys(KYC_LABEL) as KycItem[]).map((k) => [KYC_LABEL[k], KYC_WORD[d.kyc[k].status], d.kyc[k].checkedBy ?? '—', d.kyc[k].note ?? '']) }],
    });
    sections.push({
      title: 'Legal checklist',
      kpis: d.legalNote ? [['Legal note', d.legalNote]] : undefined,
      tables: [{ head: ['Item', 'Verified', 'By', 'On', 'Note'], rows: d.legal.map((x) => [LEGAL_LABEL[x.item][0], x.verified ? 'Yes' : 'No', x.checkedBy ?? '—', day(x.checkedAt), x.note ?? '']) }],
    });
  }

  if (gpi && d.investment) {
    const inv = d.investment;
    sections.push({
      title: 'Investment',
      kpis: [['Project', inv.project.name], ['Location', inv.project.location], ['Tenure', `${inv.project.tenureMonths} months`], ['Project value', money(inv.project.projectValue)],
        ['Amount', money(inv.amount)], ['Commission rate', inv.commission ? `${inv.commission.ratePercent}%` : '—']],
      tables: [
        { title: 'Investors', head: ['Name', 'Share %', 'Relation', 'Mobile', 'Email', 'PAN', 'Accepted', 'Photo', 'Aadhaar', 'PAN card', 'Nominee'],
          rows: inv.coInvestors.map((p) => [p.fullName, p.sharePercent, p.relation ?? '—', p.mobile ?? '—', p.email ?? '—', maskPan(p.panNumber),
            p.acceptedAt ? day(p.acceptedAt) : 'No', KYC_WORD[p.kyc.PHOTO.status], KYC_WORD[p.kyc.AADHAAR.status], KYC_WORD[p.kyc.PAN.status],
            p.nominee?.fullName ? `${p.nominee.fullName} (${p.nominee.relation ?? '—'})` : '—']) },
        { title: 'Payment phases', head: ['Phase', '%', 'Amount (Rs)', 'Due', 'Pay by', 'Received (Rs)', 'Received on', 'Status'],
          rows: inv.stages.map((s) => [`Phase ${s.stageNo}`, s.percent, s.amount, day(s.dueDate), day(s.endDate), s.paidAmount, day(s.paidOn), s.state === 'PAID' ? 'Paid' : s.state.replace(/_/g, ' ').toLowerCase()]) },
        { title: 'Return schedule', head: ['Year', 'Date', 'Return', 'Amount (Rs)', 'Status', 'Paid on', 'Note'],
          rows: inv.returns.map((r) => [r.yearNo, day(r.dueDate), r.kind === 'PERCENT' ? `${r.value}%` : money(r.value), r.amount, r.state === 'PAID' ? 'Paid' : r.state.toLowerCase(), day(r.paidOn), r.note ?? '']) },
      ],
    });
  }

  sections.push({
    title: 'Physical steps',
    kpis: [
      ...(gpi ? [] : [['Advance', d.payments.find((p) => p.kind === 'ADVANCE') ? `${money(d.payments.find((p) => p.kind === 'ADVANCE')!.amount)} on ${day(d.payments.find((p) => p.kind === 'ADVANCE')!.paidOn)}` : '—'] as [string, Cell]]),
      ...(gpi ? [] : [['Registration', d.milestones.REGISTRATION ? `${day(d.milestones.REGISTRATION.doneOn)} · ${d.milestones.REGISTRATION.reference ?? ''}` : '—'] as [string, Cell]]),
      ['Agreement', d.milestones.AGREEMENT ? day(d.milestones.AGREEMENT.doneOn) : '—'],
    ],
    tables: d.appointments.length ? [{ title: 'Office visits', head: ['For', 'When', 'Place', 'Contact', 'Cancelled'],
      rows: d.appointments.map((a) => [PURPOSE_LABEL[a.purpose] ?? a.purpose, fmtDate(a.visitAt), a.placeType === 'SGK_OFFICE' ? `${a.officeName ?? ''}, ${a.address ?? ''}` : `Sub-Registrar: ${a.subRegistrarName ?? ''}`,
        [a.contactName, a.contactPhone].filter(Boolean).join(' · ') || '—', a.cancelled ? 'Yes' : 'No']) }] : [],
  });

  sections.push({
    title: 'Money recorded',
    tables: [{ head: ['What', 'Phase', 'Amount (Rs)', 'Date', 'Mode', 'Reference', 'Status', 'Note'],
      rows: d.payments.map((p) => [MONEY_KIND[p.kind] ?? p.kind, p.stageNo ? `Phase ${p.stageNo}` : '', p.amount, day(p.paidOn), p.mode, p.reference ?? '', PAY_STATUS_LABEL[p.status] ?? p.status, p.note ?? '']) }],
  });

  const c = d.commissionLines;
  sections.push({
    title: 'Commission',
    kpis: [['Total after TDS', money(c.totals.net)], ['Paid', money(c.totals.paid)], ['Due', money(c.totals.due)],
      // Not for a deal paid the old way (one commission on the whole amount at Close).
      ...(c.lines.some((l) => l.wholeDeal) ? [] : [[c.progress.kind === 'LAND' ? 'Land paid for by investors' : 'Investment received', `${money(c.progress.received)} of ${money(c.progress.total)}`] as [string, Cell]]),
      ['Paid to', d.payee ? `${d.payee.paidTo === 'NOMINEE' ? `Nominee ${d.payee.nomineeName ?? ''} · ` : ''}${d.payee.holderName} · A/c XXXX${d.payee.account.slice(-4)} · ${d.payee.ifsc}` : '—']],
    tables: [{ head: ['Phase', 'From', 'Received on', 'On (Rs)', 'Rate %', 'Gross (Rs)', 'TDS (Rs)', 'Net (Rs)', 'Status', 'Paid on', 'UTR'],
      rows: c.lines.map((l) => [l.wholeDeal ? 'Whole deal' : `Phase ${l.stageNo}`, l.fromDealCode ?? '', day(l.receivedOn), l.base, l.ratePercent, l.gross, l.tds, l.net,
        l.status === 'PAID' ? 'Paid' : 'Due', day(l.paidOn), l.utr ?? '']) }],
  });

  if (c.landowner && c.landowner.length) {
    sections.push({
      title: 'Landowner payments',
      tables: [{ head: ['Payment', 'Received on', 'Received (Rs)', 'Land part (Rs)', 'GPL comm. (Rs)', 'GPI comm. (Rs)', 'Advance back (Rs)', 'To landowner (Rs)', 'Status', 'Paid on', 'UTR'],
        rows: c.landowner.map((l) => [`${l.fromDealCode} phase ${l.stageNo}`, day(l.receivedOn), l.received, l.landPart, l.gplCommission, l.gpiCommission, l.advanceRecovered, l.amount,
          l.status === 'PAID' ? 'Paid' : l.amount > 0 ? 'To pay' : 'Nothing to pay', day(l.paidOn), l.utr ?? '']) }],
    });
  }

  sections.push({
    title: 'Documents on file',
    tables: [{ head: ['Document', 'File (name only; the file stays in SGK\'s secure store)', 'Added'], rows: d.files.map((f) => [FILE_LABEL[f.kind] ?? f.kind, f.name, f.uploadedAt ? day(f.uploadedAt) : '—']) }],
  });

  sections.push({
    title: 'History',
    tables: [{ head: ['When', 'What', 'By', 'Comment'], rows: d.history.map((h) => [fmtDate(h.at), EVENT_LABEL[h.event] ?? h.event.replace(/_/g, ' ').toLowerCase(), h.by, h.comment ?? '']) }],
  });

  return {
    title: `${d.dealCode} · ${d.title}`,
    meta: [['Deal', `${d.dealCode} (${gpi ? 'Investment' : 'Land deal'})`], ['Status', d.statusLabel], ['Exported by', exportedBy], ['Exported at', `${exportedAt()} IST`]],
    sections,
  };
}
