import { Body, Controller, Delete, Get, HttpCode, Inject, NotFoundException, Param, Patch, Post, Put, Query, Res, StreamableFile, UploadedFile, UploadedFiles, UseGuards, UseInterceptors } from '@nestjs/common';
import type { Response } from 'express';
import { FileFieldsInterceptor, FileInterceptor } from '@nestjs/platform-express';
import { InvestorContext, PartnerContext, RequestMeta, StaffContext } from '../auth/auth-context';
import { Pool } from 'pg';
import { PG_POOL } from '../database/database.module';
import { ensureActivePartner } from '../partners/active-partner';
import { Auth, AuthGuard, Meta, RequireActor, RequirePermissions } from '../auth/guards';
import { IrmApprovalsService } from './irm-approvals.service';
import { IrmBankService } from './irm-bank.service';
import { Upload } from './irm-files.service';
import { IrmInvestorsService } from './irm-investors.service';
import { IrmLinkService } from './irm-link.service';
import { IrmMaterialsService } from './irm-materials.service';
import { IrmMeService } from './irm-me.service';
import { IrmPartnerService } from './irm-partner.service';
import { IrmRequestsService } from './irm-requests.service';
import { IrmMoneyService } from './irm-money.service';
import { IRM_PERMISSION } from './irm-permissions';
import { IrmPayoutsService } from './irm-payouts.service';
import { IrmPipelineService } from './irm-pipeline.service';
import { IrmProofService } from './irm-proof.service';
import { IrmSettingsService } from './irm-settings.service';

/** Streams a made or watermarked file; never cached. */
function sendFile(res: Response, body: Buffer, mimeType: string, name: string, disposition: 'inline' | 'attachment') {
  res.setHeader('Content-Type', mimeType);
  res.setHeader('Content-Disposition', `${disposition}; filename="${encodeURIComponent(name)}"`);
  res.setHeader('Cache-Control', 'no-store');
  return new StreamableFile(body);
}

const ONE_FILE = (field: string) => FileInterceptor(field, { limits: { fileSize: 10 * 1024 * 1024, files: 1, fields: 20, fieldSize: 10_000 } });

/** The investor panel (/investor): only INVESTOR sessions, only their own data. */
@Controller('investor')
@UseGuards(AuthGuard)
@RequireActor('INVESTOR')
export class IrmInvestorController {
  constructor(
    private readonly me: IrmMeService, private readonly bank: IrmBankService, private readonly payouts: IrmPayoutsService, private readonly approvals: IrmApprovalsService,
    private readonly proof: IrmProofService, private readonly materials: IrmMaterialsService, private readonly requests: IrmRequestsService,
  ) {}

  // ---------- I09 questions and requests (IRM Phase 5) ----------
  @Get('requests')
  myRequests(@Auth() a: InvestorContext) {
    return this.requests.mine(a.investorId);
  }

  @Get('requests/:id')
  myRequest(@Auth() a: InvestorContext, @Param('id') id: string) {
    return this.requests.mineOne(a.investorId, id);
  }

  @Post('requests')
  raise(@Auth() a: InvestorContext, @Body() body: Record<string, unknown>, @Meta() meta: RequestMeta) {
    return this.requests.raise(a.investorId, body ?? {}, meta);
  }

  @Post('requests/:id/messages')
  reply(@Auth() a: InvestorContext, @Param('id') id: string, @Body() body: Record<string, unknown>, @Meta() meta: RequestMeta) {
    return this.requests.investorMessage(a.investorId, id, body ?? {}, meta);
  }

  // ---------- I05 Materials, payout advice and statements as PDF (IRM Phase 4) ----------
  @Get('projects/:dealId/materials')
  projectMaterials(@Auth() a: InvestorContext, @Param('dealId') dealId: string) {
    return this.materials.forInvestor(a.investorId, dealId);
  }

  @Get('quality-records/:id/report')
  async qualityReport(@Auth() a: InvestorContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    const f = await this.materials.investorReport(a.investorId, id);
    return sendFile(res, f.body, f.mimeType, f.name, 'inline');
  }

  @Get('payouts/:id/pdf')
  async advicePdf(@Auth() a: InvestorContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    const f = await this.payouts.advicePdf(id, a.investorId);
    return sendFile(res, f.body, 'application/pdf', f.name, 'attachment');
  }

  @Get('statements')
  async statements(@Auth() a: InvestorContext) {
    return { years: await this.payouts.statementYears(a.investorId) };
  }

  @Get('statements/:fy')
  async statement(@Auth() a: InvestorContext, @Param('fy') fy: string, @Res({ passthrough: true }) res: Response) {
    const f = await this.payouts.statementPdf(a.investorId, fy);
    return sendFile(res, f.body, 'application/pdf', f.name, 'attachment');
  }

  // ---------- I03 Site update (IRM Phase 3) ----------
  @Get('updates/:id')
  update(@Auth() a: InvestorContext, @Param('id') id: string) {
    return this.proof.investorUpdate(a.investorId, id);
  }

  @Get('media/:id/url')
  media(@Auth() a: InvestorContext, @Param('id') id: string) {
    return this.proof.investorMedia(a.investorId, id);
  }

  // ---------- I02 Progress, I04 Approvals (IRM Phase 2) ----------
  @Get('projects/:dealId/progress')
  progress(@Auth() a: InvestorContext, @Param('dealId') dealId: string, @Query() q: Record<string, unknown>) {
    return this.me.progress(a.investorId, dealId, q ?? {});
  }

  @Get('projects/:dealId/approvals')
  projectApprovals(@Auth() a: InvestorContext, @Param('dealId') dealId: string) {
    return this.approvals.forInvestor(a.investorId, dealId);
  }

  /** The approval letter as a watermarked, view-only copy (only once Approved). */
  @Get('approvals/:id/letter')
  async letter(@Auth() a: InvestorContext, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    const f = await this.approvals.investorLetter(a.investorId, id);
    res.setHeader('Content-Type', f.mimeType);
    res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(f.name)}"`);
    res.setHeader('Cache-Control', 'no-store');
    return new StreamableFile(f.body);
  }

  @Get('home')
  home(@Auth() a: InvestorContext) {
    return this.me.home(a.investorId);
  }

  @Get('projects')
  projects(@Auth() a: InvestorContext) {
    return this.me.projects(a.investorId);
  }

  @Get('projects/:dealId')
  project(@Auth() a: InvestorContext, @Param('dealId') dealId: string) {
    return this.me.project(a.investorId, dealId);
  }

  @Get('money')
  money(@Auth() a: InvestorContext) {
    return this.me.money(a.investorId);
  }

  @Get('files/:id/url')
  file(@Auth() a: InvestorContext, @Param('id') id: string, @Meta() meta: RequestMeta) {
    return this.me.fileLink(a.investorId, id, meta);
  }

  @Get('payments/:id/receipt')
  receipt(@Auth() a: InvestorContext, @Param('id') id: string, @Meta() meta: RequestMeta) {
    return this.me.receiptOfPayment(a.investorId, id, meta);
  }

  @Get('payouts/:id')
  advice(@Auth() a: InvestorContext, @Param('id') id: string) {
    return this.payouts.advice(id, a.investorId);
  }

  @Get('profile')
  profile(@Auth() a: InvestorContext) {
    return this.me.profile(a.investorId);
  }

  @Put('profile/whatsapp')
  whatsapp(@Auth() a: InvestorContext, @Body() body: Record<string, unknown>, @Meta() meta: RequestMeta) {
    return this.me.setWhatsapp(a.investorId, body ?? {}, meta);
  }

  /** Add or change the bank account: first POST /auth/investor/step-up for a code, then this with the code and the proof. */
  @Post('bank')
  @HttpCode(200)
  @UseInterceptors(ONE_FILE('proof'))
  saveBank(@Auth() a: InvestorContext, @Body() body: Record<string, unknown>, @UploadedFile() file: Upload | undefined, @Meta() meta: RequestMeta) {
    return this.bank.submit(a.investorId, body ?? {}, file, meta);
  }
}

/** IRM for SGK staff (/irm/admin): Collections, Payouts, Investors, Bank checks, Settings. */
@Controller('irm/admin')
@UseGuards(AuthGuard)
@RequireActor('STAFF')
export class IrmStaffController {
  constructor(
    private readonly money: IrmMoneyService,
    private readonly payouts: IrmPayoutsService,
    private readonly investors: IrmInvestorsService,
    private readonly bank: IrmBankService,
    private readonly settings: IrmSettingsService,
  ) {}

  // ---------- Phase 4: Remind now, advice PDF, statements ----------
  @Post('collections/remind')
  @HttpCode(200)
  @RequirePermissions(IRM_PERMISSION.paymentRecord)
  remind(@Auth() a: StaffContext, @Body() body: Record<string, unknown>, @Meta() meta: RequestMeta) {
    return this.money.remindNow(a, body ?? {}, meta);
  }

  @Get('payouts/:id/pdf')
  @RequirePermissions(IRM_PERMISSION.view)
  async advicePdf(@Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    const f = await this.payouts.advicePdf(id, null);
    return sendFile(res, f.body, 'application/pdf', f.name, 'attachment');
  }

  @Get('investors/:id/statements')
  @RequirePermissions(IRM_PERMISSION.view)
  async statementYears(@Param('id') id: string) {
    if (!/^[0-9a-f-]{36}$/i.test(id)) return { years: [] };
    return { years: await this.payouts.statementYears(id) };
  }

  @Get('investors/:id/statements/:fy')
  @RequirePermissions(IRM_PERMISSION.view)
  async statement(@Param('id') id: string, @Param('fy') fy: string, @Res({ passthrough: true }) res: Response) {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new NotFoundException();
    const f = await this.payouts.statementPdf(id, fy);
    return sendFile(res, f.body, 'application/pdf', f.name, 'attachment');
  }

  // ---------- A05 Collections ----------
  @Get('collections')
  @RequirePermissions(IRM_PERMISSION.view)
  collections(@Query() q: Record<string, unknown>) {
    return this.money.collections(q ?? {});
  }

  @Post('holdings/:holdingId/stage-payments')
  @HttpCode(200)
  @RequirePermissions(IRM_PERMISSION.paymentRecord)
  @UseInterceptors(ONE_FILE('receipt'))
  recordPayment(@Auth() a: StaffContext, @Param('holdingId') holdingId: string, @Body() body: Record<string, unknown>, @UploadedFile() file: Upload | undefined, @Meta() meta: RequestMeta) {
    return this.money.recordPayment(a, holdingId, body ?? {}, file, meta);
  }

  @Post('stage-payments/:eventId/reverse')
  @HttpCode(200)
  @RequirePermissions(IRM_PERMISSION.paymentRecord)
  reversePayment(@Auth() a: StaffContext, @Param('eventId') eventId: string, @Body() body: Record<string, unknown>, @Meta() meta: RequestMeta) {
    return this.money.reversePayment(a, eventId, body ?? {}, meta);
  }

  @Post('holdings/:holdingId/stages/:stageNo/extend')
  @HttpCode(200)
  @RequirePermissions(IRM_PERMISSION.datesChange)
  extend(@Auth() a: StaffContext, @Param('holdingId') holdingId: string, @Param('stageNo') stageNo: string, @Body() body: Record<string, unknown>, @Meta() meta: RequestMeta) {
    return this.money.extendStage(a, holdingId, Number(stageNo), body ?? {}, meta);
  }

  /** Moves one payment phase for every unpaid investor of a project. */
  @Post('projects/:projectId/stages/:stageNo/dates')
  @HttpCode(200)
  @RequirePermissions(IRM_PERMISSION.datesChange)
  moveStage(@Auth() a: StaffContext, @Param('projectId') projectId: string, @Param('stageNo') stageNo: string, @Body() body: Record<string, unknown>, @Meta() meta: RequestMeta) {
    return this.money.moveProjectStage(a, projectId, Number(stageNo), body ?? {}, meta);
  }

  @Post('holdings/:holdingId/stages/:stageNo/default')
  @HttpCode(200)
  @RequirePermissions(IRM_PERMISSION.datesChange)
  markDefault(@Auth() a: StaffContext, @Param('holdingId') holdingId: string, @Param('stageNo') stageNo: string, @Body() body: Record<string, unknown>, @Meta() meta: RequestMeta) {
    return this.money.defaultStage(a, holdingId, Number(stageNo), body ?? {}, meta);
  }

  // ---------- A06 Payouts ----------
  @Get('payouts')
  @RequirePermissions(IRM_PERMISSION.view)
  payoutList(@Auth() a: StaffContext, @Query() q: Record<string, unknown>) {
    return this.payouts.list(q ?? {}, a);
  }

  @Post('holdings/:holdingId/returns/:returnId/payouts')
  @HttpCode(200)
  @RequirePermissions(IRM_PERMISSION.payoutRecord)
  @UseInterceptors(ONE_FILE('receipt'))
  recordPayout(@Auth() a: StaffContext, @Param('holdingId') holdingId: string, @Param('returnId') returnId: string, @Body() body: Record<string, unknown>,
    @UploadedFile() file: Upload | undefined, @Meta() meta: RequestMeta) {
    return this.payouts.record(a, holdingId, returnId, body ?? {}, file, meta);
  }

  @Post('holdings/:holdingId/returns/:returnId/hold')
  @HttpCode(200)
  @RequirePermissions(IRM_PERMISSION.payoutRecord)
  hold(@Auth() a: StaffContext, @Param('holdingId') holdingId: string, @Param('returnId') returnId: string, @Body() body: Record<string, unknown>, @Meta() meta: RequestMeta) {
    return this.payouts.hold(a, holdingId, returnId, body ?? {}, meta);
  }

  @Post('payouts/:id/reverse')
  @HttpCode(200)
  @RequirePermissions(IRM_PERMISSION.payoutRecord)
  reversePayout(@Auth() a: StaffContext, @Param('id') id: string, @Body() body: Record<string, unknown>, @Meta() meta: RequestMeta) {
    return this.payouts.reverse(a, id, body ?? {}, meta);
  }

  @Get('payouts/:id')
  @RequirePermissions(IRM_PERMISSION.view)
  advice(@Param('id') id: string) {
    return this.payouts.advice(id, null);
  }

  // ---------- A07 Investors ----------
  @Get('investors')
  @RequirePermissions(IRM_PERMISSION.view)
  investorList(@Query() q: Record<string, unknown>) {
    return this.investors.list(q ?? {});
  }

  @Get('investors/:id')
  @RequirePermissions(IRM_PERMISSION.view)
  investor(@Auth() a: StaffContext, @Param('id') id: string) {
    return this.investors.detail(a, id);
  }

  @Post('investors/:id/welcome')
  @HttpCode(200)
  @RequirePermissions(IRM_PERMISSION.investorManage)
  welcome(@Auth() a: StaffContext, @Param('id') id: string, @Meta() meta: RequestMeta) {
    return this.investors.sendWelcome(a, id, meta);
  }

  @Post('investors/:id/status')
  @HttpCode(200)
  @RequirePermissions(IRM_PERMISSION.investorManage)
  status(@Auth() a: StaffContext, @Param('id') id: string, @Body() body: Record<string, unknown>, @Meta() meta: RequestMeta) {
    return this.investors.setStatus(a, id, body ?? {}, meta);
  }

  @Post('investors/:id/contact-change')
  @HttpCode(200)
  @RequirePermissions(IRM_PERMISSION.investorManage)
  contactChange(@Auth() a: StaffContext, @Param('id') id: string, @Body() body: Record<string, unknown>, @Meta() meta: RequestMeta) {
    return this.investors.requestContactChange(a, id, body ?? {}, meta);
  }

  @Post('investors/:id/contact-change/:changeId/confirm')
  @HttpCode(200)
  @RequirePermissions(IRM_PERMISSION.investorManage)
  confirmContactChange(@Auth() a: StaffContext, @Param('id') id: string, @Param('changeId') changeId: string, @Body() body: Record<string, unknown>, @Meta() meta: RequestMeta) {
    return this.investors.confirmContactChange(a, id, changeId, body ?? {}, meta);
  }

  // ---------- A08 Bank checks ----------
  @Get('bank')
  @RequirePermissions(IRM_PERMISSION.bankVerify)
  bankQueue(@Query() q: Record<string, unknown>) {
    return this.bank.queue(q ?? {});
  }

  @Get('bank/:investorId/full')
  @RequirePermissions(IRM_PERMISSION.bankVerify)
  reveal(@Auth() a: StaffContext, @Param('investorId') investorId: string, @Meta() meta: RequestMeta) {
    return this.bank.reveal(a, investorId, meta);
  }

  @Post('bank/:investorId/decision')
  @HttpCode(200)
  @RequirePermissions(IRM_PERMISSION.bankVerify)
  bankDecision(@Auth() a: StaffContext, @Param('investorId') investorId: string, @Body() body: Record<string, unknown>, @Meta() meta: RequestMeta) {
    return this.bank.decide(a, investorId, body ?? {}, meta);
  }

  // ---------- settings ----------
  @Get('settings')
  @RequirePermissions(IRM_PERMISSION.view)
  settingsView() {
    return this.settings.view();
  }

  @Put('settings')
  @RequirePermissions(IRM_PERMISSION.settings)
  settingsSave(@Auth() a: StaffContext, @Body() body: Record<string, unknown>, @Meta() meta: RequestMeta) {
    return this.settings.save(a, body ?? {}, meta);
  }
}


/**
 * IRM Phase 2 for staff (/irm/admin): A01 Projects board, A02 Project setup (template, phases, milestones, dates,
 * approval links, site boundary), revised-date requests, the template library and A04 Approvals.
 */
@Controller('irm/admin')
@UseGuards(AuthGuard)
@RequireActor('STAFF')
export class IrmPipelineController {
  constructor(private readonly pipeline: IrmPipelineService, private readonly approvals: IrmApprovalsService, private readonly link: IrmLinkService) {}

  // ---------- A01 Projects board ----------
  @Get('projects')
  @RequirePermissions(IRM_PERMISSION.view)
  board(@Auth() a: StaffContext) {
    return this.pipeline.board(a);
  }

  @Get('templates')
  @RequirePermissions(IRM_PERMISSION.view)
  templates() {
    return this.pipeline.templates();
  }

  @Get('templates/:id')
  @RequirePermissions(IRM_PERMISSION.view)
  template(@Param('id') id: string) {
    return this.pipeline.template(id);
  }

  @Post('templates')
  @RequirePermissions(IRM_PERMISSION.settings)
  addTemplate(@Auth() a: StaffContext, @Body() body: Record<string, unknown>, @Meta() meta: RequestMeta) {
    return this.pipeline.saveTemplate(a, null, body ?? {}, meta);
  }

  @Put('templates/:id')
  @RequirePermissions(IRM_PERMISSION.settings)
  saveTemplate(@Auth() a: StaffContext, @Param('id') id: string, @Body() body: Record<string, unknown>, @Meta() meta: RequestMeta) {
    return this.pipeline.saveTemplate(a, id, body ?? {}, meta);
  }

  // ---------- A02 Project setup ----------
  @Post('projects/:projectId/setup')
  @RequirePermissions(IRM_PERMISSION.projectSetup)
  setUp(@Auth() a: StaffContext, @Param('projectId') projectId: string, @Body() body: Record<string, unknown>, @Meta() meta: RequestMeta) {
    return this.pipeline.setUp(a, projectId, body ?? {}, meta);
  }

  @Get('projects/:projectId')
  @RequirePermissions(IRM_PERMISSION.view)
  project(@Auth() a: StaffContext, @Param('projectId') projectId: string) {
    return this.pipeline.view(a, projectId);
  }

  @Put('projects/:projectId/settings')
  @RequirePermissions(IRM_PERMISSION.projectSetup)
  saveSettings(@Auth() a: StaffContext, @Param('projectId') projectId: string, @Body() body: Record<string, unknown>, @Meta() meta: RequestMeta) {
    return this.pipeline.saveSettings(a, projectId, body ?? {}, meta);
  }

  // ---------- development phases linked to payment phases ----------
  @Get('projects/:projectId/payment-link')
  @RequirePermissions(IRM_PERMISSION.view)
  paymentLink(@Auth() a: StaffContext, @Param('projectId') projectId: string) {
    return this.link.view(a, projectId);
  }

  @Put('projects/:projectId/payment-link')
  @RequirePermissions(IRM_PERMISSION.projectSetup)
  savePaymentLink(@Auth() a: StaffContext, @Param('projectId') projectId: string, @Body() body: Record<string, unknown>, @Meta() meta: RequestMeta) {
    return this.link.save(a, projectId, body ?? {}, meta);
  }

  @Post('projects/:projectId/save-template')
  @HttpCode(200)
  @RequirePermissions(IRM_PERMISSION.settings)
  saveAsTemplate(@Auth() a: StaffContext, @Param('projectId') projectId: string, @Body() body: Record<string, unknown>, @Meta() meta: RequestMeta) {
    return this.pipeline.saveProjectAsTemplate(a, projectId, body ?? {}, meta);
  }

  @Post('projects/:projectId/phases')
  @RequirePermissions(IRM_PERMISSION.projectSetup)
  addPhase(@Auth() a: StaffContext, @Param('projectId') projectId: string, @Body() body: Record<string, unknown>, @Meta() meta: RequestMeta) {
    return this.pipeline.addPhase(a, projectId, body ?? {}, meta);
  }

  @Patch('phases/:id')
  @RequirePermissions(IRM_PERMISSION.projectSetup)
  updatePhase(@Auth() a: StaffContext, @Param('id') id: string, @Body() body: Record<string, unknown>, @Meta() meta: RequestMeta) {
    return this.pipeline.updatePhase(a, id, body ?? {}, meta);
  }

  @Delete('phases/:id')
  @RequirePermissions(IRM_PERMISSION.projectSetup)
  deletePhase(@Auth() a: StaffContext, @Param('id') id: string, @Meta() meta: RequestMeta) {
    return this.pipeline.deletePhase(a, id, meta);
  }

  @Post('phases/:id/milestones')
  @RequirePermissions(IRM_PERMISSION.projectSetup)
  addMilestone(@Auth() a: StaffContext, @Param('id') id: string, @Body() body: Record<string, unknown>, @Meta() meta: RequestMeta) {
    return this.pipeline.addMilestone(a, id, body ?? {}, meta);
  }

  @Patch('milestones/:id')
  @RequirePermissions(IRM_PERMISSION.projectSetup)
  updateMilestone(@Auth() a: StaffContext, @Param('id') id: string, @Body() body: Record<string, unknown>, @Meta() meta: RequestMeta) {
    return this.pipeline.updateMilestone(a, id, body ?? {}, meta);
  }

  @Delete('milestones/:id')
  @RequirePermissions(IRM_PERMISSION.projectSetup)
  deleteMilestone(@Auth() a: StaffContext, @Param('id') id: string, @Meta() meta: RequestMeta) {
    return this.pipeline.deleteMilestone(a, id, meta);
  }

  /** Start / hold / reset a milestone. PMs may only start an unlocked one; the rest needs Project setup. */
  @Post('milestones/:id/status')
  @HttpCode(200)
  @RequirePermissions(IRM_PERMISSION.updatePost)
  milestoneStatus(@Auth() a: StaffContext, @Param('id') id: string, @Body() body: Record<string, unknown>, @Meta() meta: RequestMeta) {
    return this.pipeline.setStatus(a, id, body ?? {}, meta);
  }

  @Post('milestones/:id/date-requests')
  @RequirePermissions(IRM_PERMISSION.updatePost)
  proposeDates(@Auth() a: StaffContext, @Param('id') id: string, @Body() body: Record<string, unknown>, @Meta() meta: RequestMeta) {
    return this.pipeline.proposeDates(a, id, body ?? {}, meta);
  }

  @Post('date-requests/:id/decision')
  @HttpCode(200)
  @RequirePermissions(IRM_PERMISSION.projectSetup)
  decideDates(@Auth() a: StaffContext, @Param('id') id: string, @Body() body: Record<string, unknown>, @Meta() meta: RequestMeta) {
    return this.pipeline.decideDates(a, id, body ?? {}, meta);
  }

  // ---------- A04 Approvals ----------
  @Get('approvals')
  @RequirePermissions(IRM_PERMISSION.view)
  approvalList(@Auth() a: StaffContext, @Query() q: Record<string, unknown>) {
    return this.approvals.list(a, q ?? {});
  }

  @Post('projects/:projectId/approvals')
  @RequirePermissions(IRM_PERMISSION.updatePost)
  addApproval(@Auth() a: StaffContext, @Param('projectId') projectId: string, @Body() body: Record<string, unknown>, @Meta() meta: RequestMeta) {
    return this.approvals.create(a, projectId, body ?? {}, meta);
  }

  @Patch('approvals/:id')
  @RequirePermissions(IRM_PERMISSION.updatePost)
  updateApproval(@Auth() a: StaffContext, @Param('id') id: string, @Body() body: Record<string, unknown>, @Meta() meta: RequestMeta) {
    return this.approvals.update(a, id, body ?? {}, meta);
  }

  @Delete('approvals/:id')
  @RequirePermissions(IRM_PERMISSION.projectSetup)
  removeApproval(@Auth() a: StaffContext, @Param('id') id: string, @Meta() meta: RequestMeta) {
    return this.approvals.remove(a, id, meta);
  }

  @Post('approvals/:id/letter')
  @HttpCode(200)
  @RequirePermissions(IRM_PERMISSION.updatePost)
  @UseInterceptors(ONE_FILE('file'))
  letter(@Auth() a: StaffContext, @Param('id') id: string, @UploadedFile() file: Upload | undefined, @Meta() meta: RequestMeta) {
    return this.approvals.uploadLetter(a, id, file, meta);
  }

  @Get('approvals/:id/letter')
  @RequirePermissions(IRM_PERMISSION.view)
  letterLink(@Auth() a: StaffContext, @Param('id') id: string) {
    return this.approvals.letterLink(a, id);
  }
}

/** A 5 MB part of a photo or video upload (multipart field "chunk"). */
const CHUNK_FILE = FileInterceptor('chunk', { limits: { fileSize: 5 * 1024 * 1024 + 1024, files: 1, fields: 5, fieldSize: 1000 } });

/**
 * IRM Phase 3 for staff (/irm/admin and /irm/pm): Project Managers' sites (M01, M02), site updates with chunked photo
 * and video upload (M03–M05), exceptions, the A03 review queue (publish, send back, reject), and assigning PMs.
 * A PM reaches only assigned projects (assertProjectScope); a person sees and changes only their own drafts.
 */
@Controller('irm')
@UseGuards(AuthGuard)
@RequireActor('STAFF')
export class IrmProofController {
  constructor(private readonly proof: IrmProofService) {}

  // ---------- M01, M02 ----------
  @Get('pm/sites')
  @RequirePermissions(IRM_PERMISSION.updatePost)
  sites(@Auth() a: StaffContext) {
    return this.proof.sites(a);
  }

  @Get('pm/projects/:projectId')
  @RequirePermissions(IRM_PERMISSION.updatePost)
  site(@Auth() a: StaffContext, @Param('projectId') projectId: string) {
    return this.proof.site(a, projectId);
  }

  // ---------- Project Managers on a project (A02) ----------
  @Get('admin/project-managers')
  @RequirePermissions(IRM_PERMISSION.projectSetup)
  managers() {
    return this.proof.managersPicker();
  }

  @Post('admin/projects/:projectId/managers')
  @HttpCode(200)
  @RequirePermissions(IRM_PERMISSION.projectSetup)
  assign(@Auth() a: StaffContext, @Param('projectId') projectId: string, @Body() body: Record<string, unknown>, @Meta() meta: RequestMeta) {
    return this.proof.assignManager(a, projectId, body ?? {}, meta);
  }

  @Delete('admin/projects/:projectId/managers/:staffId')
  @RequirePermissions(IRM_PERMISSION.projectSetup)
  unassign(@Auth() a: StaffContext, @Param('projectId') projectId: string, @Param('staffId') staffId: string, @Meta() meta: RequestMeta) {
    return this.proof.removeManager(a, projectId, staffId, meta);
  }

  // ---------- updates (M04) ----------
  @Post('admin/updates')
  @RequirePermissions(IRM_PERMISSION.updatePost)
  create(@Auth() a: StaffContext, @Body() body: Record<string, unknown>, @Meta() meta: RequestMeta) {
    return this.proof.create(a, body ?? {}, meta);
  }

  @Get('admin/updates')
  @RequirePermissions(IRM_PERMISSION.view)
  queue(@Auth() a: StaffContext, @Query() q: Record<string, unknown>) {
    return this.proof.queue(a, q ?? {});
  }

  @Get('admin/updates/:id')
  @RequirePermissions(IRM_PERMISSION.view)
  view(@Auth() a: StaffContext, @Param('id') id: string) {
    return this.proof.view(a, id);
  }

  @Patch('admin/updates/:id')
  @RequirePermissions(IRM_PERMISSION.updatePost)
  patch(@Auth() a: StaffContext, @Param('id') id: string, @Body() body: Record<string, unknown>) {
    return this.proof.patch(a, id, body ?? {});
  }

  @Post('admin/updates/:id/media')
  @RequirePermissions(IRM_PERMISSION.updatePost)
  init(@Auth() a: StaffContext, @Param('id') id: string, @Body() body: Record<string, unknown>, @Meta() meta: RequestMeta) {
    return this.proof.initMedia(a, id, body ?? {}, meta);
  }

  @Put('admin/media/:id/chunks/:n')
  @RequirePermissions(IRM_PERMISSION.updatePost)
  @UseInterceptors(CHUNK_FILE)
  chunk(@Auth() a: StaffContext, @Param('id') id: string, @Param('n') n: string, @UploadedFile() file: Upload | undefined) {
    return this.proof.chunk(a, id, n, file);
  }

  @Get('admin/media/:id/upload')
  @RequirePermissions(IRM_PERMISSION.updatePost)
  uploadStatus(@Auth() a: StaffContext, @Param('id') id: string) {
    return this.proof.uploadStatus(a, id);
  }

  @Post('admin/media/:id/complete')
  @HttpCode(200)
  @RequirePermissions(IRM_PERMISSION.updatePost)
  complete(@Auth() a: StaffContext, @Param('id') id: string, @Meta() meta: RequestMeta) {
    return this.proof.complete(a, id, meta);
  }

  @Delete('admin/media/:id')
  @RequirePermissions(IRM_PERMISSION.updatePost)
  removeMedia(@Auth() a: StaffContext, @Param('id') id: string) {
    return this.proof.removeMedia(a, id);
  }

  @Get('admin/media/:id/url')
  @RequirePermissions(IRM_PERMISSION.view)
  mediaLink(@Auth() a: StaffContext, @Param('id') id: string, @Query('original') original?: string) {
    return this.proof.staffMediaLink(a, id, original === '1');
  }

  @Post('admin/updates/:id/submit')
  @HttpCode(200)
  @RequirePermissions(IRM_PERMISSION.updatePost)
  submit(@Auth() a: StaffContext, @Param('id') id: string, @Meta() meta: RequestMeta) {
    return this.proof.submit(a, id, meta);
  }

  @Post('admin/updates/:id/exception-request')
  @HttpCode(200)
  @RequirePermissions(IRM_PERMISSION.updatePost)
  askException(@Auth() a: StaffContext, @Param('id') id: string, @Body() body: Record<string, unknown>, @Meta() meta: RequestMeta) {
    return this.proof.askException(a, id, body ?? {}, meta);
  }

  // ---------- A03 review ----------
  @Post('admin/updates/:id/exception')
  @HttpCode(200)
  @RequirePermissions(IRM_PERMISSION.updatePublish)
  grant(@Auth() a: StaffContext, @Param('id') id: string, @Body() body: Record<string, unknown>, @Meta() meta: RequestMeta) {
    return this.proof.grantException(a, id, body ?? {}, meta);
  }

  @Post('admin/updates/:id/publish')
  @HttpCode(200)
  @RequirePermissions(IRM_PERMISSION.updatePublish)
  publish(@Auth() a: StaffContext, @Param('id') id: string, @Meta() meta: RequestMeta) {
    return this.proof.publish(a, id, meta);
  }

  @Post('admin/updates/:id/send-back')
  @HttpCode(200)
  @RequirePermissions(IRM_PERMISSION.updatePublish)
  sendBack(@Auth() a: StaffContext, @Param('id') id: string, @Body() body: Record<string, unknown>, @Meta() meta: RequestMeta) {
    return this.proof.sendBack(a, id, body ?? {}, meta);
  }

  @Post('admin/updates/:id/reject')
  @HttpCode(200)
  @RequirePermissions(IRM_PERMISSION.updatePublish)
  reject(@Auth() a: StaffContext, @Param('id') id: string, @Body() body: Record<string, unknown>, @Meta() meta: RequestMeta) {
    return this.proof.reject(a, id, body ?? {}, meta);
  }
}

/** IRM Phase 4: material arrivals and quality records (M06, A02 / M02 Materials). PMs only on their assigned projects. */
@Controller('irm/admin')
@UseGuards(AuthGuard)
@RequireActor('STAFF')
export class IrmMaterialsController {
  constructor(private readonly materials: IrmMaterialsService) {}

  @Get('material-options')
  @RequirePermissions(IRM_PERMISSION.updatePost)
  options() {
    return this.materials.options();
  }

  @Get('projects/:projectId/materials')
  @RequirePermissions(IRM_PERMISSION.view)
  list(@Auth() a: StaffContext, @Param('projectId') projectId: string) {
    return this.materials.staffList(a, projectId);
  }

  @Post('materials')
  @UseInterceptors(ONE_FILE('invoice'))
  @RequirePermissions(IRM_PERMISSION.updatePost)
  create(@Auth() a: StaffContext, @Body() body: Record<string, unknown>, @UploadedFile() file: Upload | undefined, @Meta() meta: RequestMeta) {
    return this.materials.create(a, body ?? {}, file, meta);
  }

  @Post('materials/:id/media')
  @RequirePermissions(IRM_PERMISSION.updatePost)
  photo(@Auth() a: StaffContext, @Param('id') id: string, @Body() body: Record<string, unknown>, @Meta() meta: RequestMeta) {
    return this.materials.initPhoto(a, id, body ?? {}, meta);
  }

  @Get('materials/:id/invoice')
  @RequirePermissions(IRM_PERMISSION.view)
  invoice(@Auth() a: StaffContext, @Param('id') id: string) {
    return this.materials.invoiceLink(a, id);
  }

  @Post('materials/:id/remove')
  @HttpCode(200)
  @RequirePermissions(IRM_PERMISSION.updatePublish)
  remove(@Auth() a: StaffContext, @Param('id') id: string, @Body() body: Record<string, unknown>, @Meta() meta: RequestMeta) {
    return this.materials.remove(a, id, body ?? {}, meta);
  }

  @Post('quality-records')
  @UseInterceptors(ONE_FILE('report'))
  @RequirePermissions(IRM_PERMISSION.updatePost)
  quality(@Auth() a: StaffContext, @Body() body: Record<string, unknown>, @UploadedFile() file: Upload | undefined, @Meta() meta: RequestMeta) {
    return this.materials.createQuality(a, body ?? {}, file, meta);
  }

  @Patch('quality-records/:id')
  @RequirePermissions(IRM_PERMISSION.updatePost)
  qualityVisible(@Auth() a: StaffContext, @Param('id') id: string, @Body() body: Record<string, unknown>, @Meta() meta: RequestMeta) {
    return this.materials.setQualityVisible(a, id, body ?? {}, meta);
  }

  @Get('quality-records/:id/report')
  @RequirePermissions(IRM_PERMISSION.view)
  qualityReport(@Auth() a: StaffContext, @Param('id') id: string) {
    return this.materials.qualityReportLink(a, id);
  }
}

/** IRM Phase 5: A09 Requests and the A07 nominee claim. */
@Controller('irm/admin')
@UseGuards(AuthGuard)
@RequireActor('STAFF')
export class IrmRequestsController {
  constructor(private readonly requests: IrmRequestsService) {}

  @Get('requests')
  @RequirePermissions(IRM_PERMISSION.view)
  list(@Query() q: Record<string, unknown>) {
    return this.requests.list(q ?? {});
  }

  @Get('requests/:id')
  @RequirePermissions(IRM_PERMISSION.view)
  one(@Param('id') id: string) {
    return this.requests.staffOne(id);
  }

  @Post('requests/:id/messages')
  @RequirePermissions(IRM_PERMISSION.investorManage)
  answer(@Auth() a: StaffContext, @Param('id') id: string, @Body() body: Record<string, unknown>, @Meta() meta: RequestMeta) {
    return this.requests.answer(a, id, body ?? {}, meta);
  }

  @Post('requests/:id/decision')
  @HttpCode(200)
  @RequirePermissions(IRM_PERMISSION.investorManage)
  decide(@Auth() a: StaffContext, @Param('id') id: string, @Body() body: Record<string, unknown>, @Meta() meta: RequestMeta) {
    return this.requests.decide(a, id, body ?? {}, meta);
  }

  @Get('requests/:id/files/:which')
  @RequirePermissions(IRM_PERMISSION.investorManage)
  file(@Param('id') id: string, @Param('which') which: string) {
    return this.requests.claimFile(id, which);
  }

  @Post('investors/:id/nominee-claim')
  @UseInterceptors(FileFieldsInterceptor([{ name: 'certificate', maxCount: 1 }, { name: 'kyc', maxCount: 1 }], { limits: { fileSize: 10 * 1024 * 1024, files: 2, fields: 20, fieldSize: 10_000 } }))
  @RequirePermissions(IRM_PERMISSION.investorManage)
  claim(@Auth() a: StaffContext, @Param('id') id: string, @Body() body: Record<string, unknown>, @UploadedFiles() files: { certificate?: Upload[]; kyc?: Upload[] } | undefined, @Meta() meta: RequestMeta) {
    return this.requests.openNomineeClaim(a, id, body ?? {}, { certificate: files?.certificate?.[0], kyc: files?.kyc?.[0] }, meta);
  }
}

/** IRM Phase 5: G01 — the Growth Partner's own GPI, inside PRM (/prm/deals/:id/irm/...). */
@Controller('prm/deals/:id/irm')
@UseGuards(AuthGuard)
@RequireActor('GROWTH_PARTNER')
export class IrmPartnerController {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly partner: IrmPartnerService) {}

  @Get('progress')
  async progress(@Auth() a: PartnerContext, @Param('id') id: string, @Query() q: Record<string, unknown>) {
    await ensureActivePartner(this.pool, a.partnerId);
    return this.partner.progress(a.partnerId, id, q ?? {});
  }

  @Get('investor-payments')
  async payments(@Auth() a: PartnerContext, @Param('id') id: string) {
    await ensureActivePartner(this.pool, a.partnerId);
    return this.partner.investorPayments(a.partnerId, id);
  }

  @Get('media/:mediaId/url')
  async media(@Auth() a: PartnerContext, @Param('id') id: string, @Param('mediaId') mediaId: string) {
    await ensureActivePartner(this.pool, a.partnerId);
    return this.partner.media(a.partnerId, id, mediaId);
  }
}
