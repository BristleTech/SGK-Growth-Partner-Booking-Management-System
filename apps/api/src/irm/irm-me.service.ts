import { Inject, Injectable } from '@nestjs/common';
import { Pool } from 'pg';
import { AuditService } from '../audit/audit.service';
import { RequestMeta } from '../auth/auth-context';
import { UUID_RE } from '../common/crypto';
import { PG_POOL } from '../database/database.module';
import { ApiError } from '../errors/api-error';
import { FileLinkService } from '../files/file-links';
import { IrmBankService } from './irm-bank.service';
import { BANK_HOLD_REASON, Book, irmSettings, loadBooks } from './irm-book';
import { RETURN_LABEL, STAGE_LABEL, dayText, inr, round2, todayIst } from './irm-status';


const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
const ROW_LABEL: Record<string, string> = { RETURN: 'Return', PRINCIPAL: 'Principal', REFUND: 'Refund' };

/**
 * The investor's own screens (I01–I11). Every query is scoped to the signed-in investor: another investor's holding,
 * payment or file is "not found", never "forbidden", so its existence is not revealed.
 */
@Injectable()
export class IrmMeService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly bank: IrmBankService,
    private readonly links: FileLinkService,
    private readonly audit: AuditService,
  ) {}

  private stageView(s: Book['stages'][number]) {
    return { ...s, statusLabel: STAGE_LABEL[s.status], payments: s.payments.map(({ legacy: _l, ...p }) => p) };
  }

  private returnView(r: Book['returns'][number]) {
    return { ...r, rowLabel: ROW_LABEL[r.rowType], statusLabel: RETURN_LABEL[r.status] }; // legacy = paid before IRM: no payout advice
  }

  private holdingCard(b: Book) {
    const next = b.stages.find((s) => s.status !== 'PAID');
    const nextReturn = b.returns.find((r) => r.status !== 'SETTLED');
    return {
      dealId: b.dealId, dealCode: b.dealCode, projectId: b.projectId, projectName: b.projectName, location: b.location, sharePercent: b.sharePercent, status: b.holdingStatus,
      totals: b.totals,
      nextPayment: next ? { stageNo: next.stageNo, amount: next.balance, dueDate: next.dueDate, endDate: next.endDate, status: next.status, statusLabel: STAGE_LABEL[next.status] } : null,
      nextReturn: nextReturn ? { id: nextReturn.id, rowType: nextReturn.rowType, rowLabel: ROW_LABEL[nextReturn.rowType], yearNo: nextReturn.yearNo, amount: nextReturn.balance, dueDate: nextReturn.dueDate, status: nextReturn.status, statusLabel: RETURN_LABEL[nextReturn.status] } : null,
    };
  }

  /** I01 Home: totals, what needs attention, next payment and next return, and the desk contact. */
  async home(investorId: string) {
    const today = todayIst();
    const s = await irmSettings(this.pool);
    const [i, books, bank, unread] = await Promise.all([
      this.pool.query('SELECT full_name FROM irm.investors WHERE id = $1', [investorId]),
      loadBooks(this.pool, { investorId }, today, s),
      this.bank.mine(investorId),
      this.pool.query(`SELECT count(*)::int AS n FROM platform.notifications WHERE recipient_type = 'INVESTOR' AND recipient_id = $1 AND channel = 'IN_APP' AND status = 'SENT' AND read_at IS NULL`, [investorId]),
    ]);
    const sum = (f: (b: Book) => number) => round2(books.reduce((a, b) => a + f(b), 0));
    const attention: Array<{ kind: string; text: string; dealId?: string }> = [];
    // A return held only for the bank account is told once, on the bank card, when the investor has to act on the bank.
    const bankOnly = (r: Book['returns'][number]) => r.status === 'ON_HOLD' && r.holdReason === BANK_HOLD_REASON;
    const bankActs = !bank || bank.status === 'REJECTED';
    const waiting = round2(books.reduce((a, b) => a + b.returns.filter(bankOnly).reduce((x, r) => x + r.balance, 0), 0));
    const waitingText = waiting > 0 ? ` ${inr(waiting)} is waiting to be paid to you.` : '';
    if (!bank) attention.push({ kind: 'BANK_MISSING', text: `Add your bank account so SGK can pay your returns.${waitingText}` });
    else if (bank.status === 'REJECTED') attention.push({ kind: 'BANK_REJECTED', text: `Your bank details need a fix: ${(bank.rejectReason ?? '').replace(/\.$/, '')}.${waitingText}` });
    for (const b of books) {
      for (const st of b.stages.filter((x) => x.status === 'OVERDUE')) attention.push({ kind: 'STAGE_OVERDUE', dealId: b.dealId, text: `${b.projectName}: phase ${st.stageNo} payment is ${st.daysOverdue} days overdue.` });
      for (const st of b.stages.filter((x) => x.status === 'DUE' || x.status === 'PART_PAID')) attention.push({ kind: 'STAGE_DUE', dealId: b.dealId, text: `${b.projectName}: phase ${st.stageNo} payment is due by ${dayText(st.endDate)}.` });
      for (const r of b.returns.filter((x) => x.status === 'ON_HOLD' && !(bankActs && bankOnly(x)))) {
        const why = bankOnly(r) ? ' until your bank account is verified' : `: ${r.holdReason ?? 'ask SGK for the reason'}`;
        attention.push({ kind: 'RETURN_ON_HOLD', dealId: b.dealId, text: `${b.projectName}: a payout of ${inr(r.balance)} is on hold${why}.` });
      }
    }
    const upcoming = books.flatMap((b) => b.stages.filter((x) => x.status !== 'PAID').map((x) => ({ projectName: b.projectName, dealId: b.dealId, stageNo: x.stageNo, amount: x.balance, dueDate: x.dueDate, endDate: x.endDate, status: x.status, statusLabel: STAGE_LABEL[x.status] })))
      .sort((a, b) => a.dueDate.localeCompare(b.dueDate))[0] ?? null;
    const nextReturn = books.flatMap((b) => b.returns.filter((x) => x.status !== 'SETTLED').map((x) => ({ projectName: b.projectName, dealId: b.dealId, rowType: x.rowType, rowLabel: ROW_LABEL[x.rowType], yearNo: x.yearNo, amount: x.balance, dueDate: x.dueDate, status: x.status, statusLabel: RETURN_LABEL[x.status] })))
      .sort((a, b) => a.dueDate.localeCompare(b.dueDate))[0] ?? null;
    return {
      name: i.rows[0]?.full_name, today,
      totals: { invested: sum((b) => b.totals.committed), paid: sum((b) => b.totals.paid), balance: sum((b) => b.totals.balance), returnsReceived: sum((b) => b.totals.returnsSettled), stillToCome: sum((b) => b.totals.stillToCome) },
      projects: books.length, attention, nextPayment: upcoming, nextReturn, unread: unread.rows[0].n,
      bank: bank ? { status: bank.status, accountMasked: bank.accountMasked } : null,
      desk: { phone: s.deskPhone || null, hours: s.deskHours || null },
    };
  }

  async projects(investorId: string) {
    const books = await loadBooks(this.pool, { investorId }, todayIst());
    return { items: books.map((b) => this.holdingCard(b)) };
  }

  /** One investment: phases, returns and documents (I04–I07). */
  async project(investorId: string, dealId: string) {
    if (!UUID_RE.test(dealId)) throw new ApiError('NOT_FOUND');
    const books = await loadBooks(this.pool, { investorId, dealIds: [dealId] }, todayIst());
    const b = books[0];
    if (!b) throw new ApiError('NOT_FOUND');
    const p = (await this.pool.query('SELECT name, location, tenure_months, payment_terms FROM prm.projects WHERE id = $1', [b.projectId])).rows[0];
    const docs = (await this.pool.query(
      `SELECT id, kind, original_filename, mime_type, created_at FROM prm.files
        WHERE removed_at IS NULL AND ((project_id = $1 AND kind = 'PROJECT_DOCUMENT') OR (deal_id = $2 AND kind IN ('AGREEMENT', 'REGISTRATION_DOCUMENT')))
        ORDER BY created_at DESC`, [b.projectId, dealId])).rows;
    return {
      ...this.holdingCard(b),
      project: { name: p.name, location: p.location, tenureMonths: p.tenure_months, paymentTerms: p.payment_terms },
      gp: { name: b.gpName, gpId: b.gpCode },
      stages: b.stages.map((s) => this.stageView(s)),
      returns: b.returns.map((r) => this.returnView(r)),
      documents: docs.map((d) => ({ id: d.id, kind: d.kind, name: d.original_filename, mimeType: d.mime_type, at: iso(d.created_at) })),
    };
  }

  /** I08 Money: every payment in and every payout out, newest first. */
  async money(investorId: string) {
    const books = await loadBooks(this.pool, { investorId }, todayIst());
    const items = [
      ...books.flatMap((b) => b.stages.flatMap((s) => s.payments.map((p) => ({ type: 'PAID_IN' as const, id: p.id, projectName: b.projectName, dealId: b.dealId, label: `Phase ${s.stageNo} payment`, amount: p.amount, on: p.paidOn, reference: p.reference, hasReceipt: !!p.receiptFileId })))),
      ...books.flatMap((b) => b.returns.flatMap((r) => r.payouts.filter((x) => !x.legacy).map((x) => ({ type: 'PAID_OUT' as const, id: x.id, projectName: b.projectName, dealId: b.dealId, label: `${ROW_LABEL[r.rowType]}${r.rowType === 'RETURN' ? ` year ${r.yearNo}` : ''}`, amount: x.net, gross: x.gross, tds: x.tds, on: x.paidOn, reference: x.utr, hasReceipt: true })))),
      ...books.flatMap((b) => b.returns.flatMap((r) => r.payouts.filter((x) => x.legacy).map((x) => ({ type: 'PAID_OUT' as const, id: x.id, projectName: b.projectName, dealId: b.dealId, label: `${ROW_LABEL[r.rowType]} year ${r.yearNo}`, amount: x.net, gross: x.gross, tds: 0, on: x.paidOn, reference: x.utr, hasReceipt: false })))),
    ].sort((a, b) => b.on.localeCompare(a.on));
    return {
      items,
      totals: { paidIn: round2(items.filter((x) => x.type === 'PAID_IN').reduce((a, x) => a + x.amount, 0)), paidOut: round2(items.filter((x) => x.type === 'PAID_OUT').reduce((a, x) => a + x.amount, 0)) },
    };
  }

  /** A view link to a receipt of the investor's own payment, or a document of their investment. */
  async fileLink(investorId: string, fileId: string, meta: RequestMeta) {
    if (!UUID_RE.test(fileId)) throw new ApiError('NOT_FOUND');
    const f = (await this.pool.query(
      `SELECT f.id, f.storage_key, f.mime_type, f.kind FROM prm.files f
        WHERE f.id = $1 AND f.removed_at IS NULL AND (
          EXISTS (SELECT 1 FROM prm.money_events m JOIN irm.holdings h ON h.deal_id = m.deal_id
                   WHERE m.receipt_file_id = f.id AND m.kind = 'STAGE_PAYMENT' AND m.status = 'SUCCESS' AND h.investor_id = $2 AND (m.co_investor_id IS NULL OR m.co_investor_id = h.co_investor_id))
          OR (f.kind IN ('AGREEMENT', 'REGISTRATION_DOCUMENT') AND EXISTS (SELECT 1 FROM irm.holdings h WHERE h.deal_id = f.deal_id AND h.investor_id = $2))
          OR (f.kind = 'PROJECT_DOCUMENT' AND EXISTS (SELECT 1 FROM irm.holdings h JOIN prm.gpi_details g ON g.deal_id = h.deal_id WHERE g.project_id = f.project_id AND h.investor_id = $2)))`,
      [fileId, investorId])).rows[0];
    if (!f) throw new ApiError('NOT_FOUND');
    await this.audit.record({ category: 'BUSINESS', actorType: 'INVESTOR', actorId: investorId, action: 'IRM_FILE_OPENED', entityType: 'prm_file', entityId: f.id, metadata: { kind: f.kind }, ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId });
    return { ...this.links.create(f.storage_key, f.mime_type), mimeType: f.mime_type };
  }

  /** The receipt file of a phase payment (by money-event id), for the investor's own payments. */
  async receiptOfPayment(investorId: string, eventId: string, meta: RequestMeta) {
    if (!UUID_RE.test(eventId)) throw new ApiError('NOT_FOUND');
    const m = (await this.pool.query('SELECT receipt_file_id FROM prm.money_events WHERE id = $1', [eventId])).rows[0];
    if (!m?.receipt_file_id) throw new ApiError('NOT_FOUND');
    return this.fileLink(investorId, m.receipt_file_id, meta);
  }

  /** I10 Profile. */
  async profile(investorId: string) {
    const i = (await this.pool.query('SELECT full_name, mobile_e164, email, pan_number, whatsapp_opt_in, created_at FROM irm.investors WHERE id = $1', [investorId])).rows[0];
    if (!i) throw new ApiError('NOT_FOUND');
    const nominees = (await this.pool.query(
      `SELECT DISTINCT ON (c.nominee_name, c.nominee_relation) c.nominee_name, c.nominee_relation, pr.name AS project_name
         FROM irm.holdings h JOIN prm.co_investors c ON c.id = h.co_investor_id JOIN prm.gpi_details g ON g.deal_id = h.deal_id JOIN prm.projects pr ON pr.id = g.project_id
        WHERE h.investor_id = $1 AND c.nominee_name IS NOT NULL`, [investorId])).rows;
    const s = await irmSettings(this.pool);
    return {
      fullName: i.full_name, mobile: i.mobile_e164, email: i.email, panMasked: `${String(i.pan_number).slice(0, 2)}XXXXX${String(i.pan_number).slice(-3)}`,
      whatsappOptIn: i.whatsapp_opt_in, memberSince: iso(i.created_at), bank: await this.bank.mine(investorId),
      nominees: nominees.map((n) => ({ name: n.nominee_name, relation: n.nominee_relation, projectName: n.project_name })),
      desk: { phone: s.deskPhone || null, hours: s.deskHours || null },
      bankHoldDays: s.bankHoldDays,
    };
  }

  /** WhatsApp updates on or off (email for money messages cannot be switched off). */
  async setWhatsapp(investorId: string, body: Record<string, unknown>, meta: RequestMeta) {
    if (typeof body.whatsappOptIn !== 'boolean') throw new ApiError('VALIDATION_FAILED', { fields: { whatsappOptIn: 'Choose on or off' } });
    await this.pool.query('UPDATE irm.investors SET whatsapp_opt_in = $2, updated_at = now() WHERE id = $1', [investorId, body.whatsappOptIn]);
    await this.audit.record({ category: 'BUSINESS', actorType: 'INVESTOR', actorId: investorId, action: 'IRM_WHATSAPP_CHOICE', entityType: 'irm_investor', entityId: investorId, after: { whatsappOptIn: body.whatsappOptIn }, ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId });
    return { whatsappOptIn: body.whatsappOptIn };
  }
}

