import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Put, Query, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Pool } from 'pg';
import { AuthContext, PartnerContext, RequestMeta, StaffContext } from '../auth/auth-context';
import { Auth, AuthGuard, Meta, RequireActor, RequirePermissions } from '../auth/guards';
import { PG_POOL } from '../database/database.module';
import { ApiError } from '../errors/api-error';
import { ensureActivePartner } from '../partners/active-partner';
import { PrmClosingService } from './prm-closing.service';
import { PrmFilesService } from './prm-files.service';
import { PrmGpiService } from './prm-gpi.service';
import { PrmMarksService } from './prm-marks.service';
import { PrmConsentService } from './prm-consent.service';
import { PrmGplService, Upload } from './prm-gpl.service';
import { PrmReportsService } from './prm-reports.service';
import { PrmReviewService } from './prm-review.service';
import { PrmOverviewService } from './prm-overview.service';
import { PRM_PERMISSION } from './prm-permissions';
import { PrmSettingsService } from './prm-settings.service';

/** One file per request. Hard ceiling 25 MB; the exact limits (20 MB land documents, 5 MB KYC) are checked in code. */
const ONE_FILE = (field: string) => FileInterceptor(field, { limits: { fileSize: 25 * 1024 * 1024, files: 1, fields: 20, fieldSize: 10_000 } });

/** GP PRM for Growth Partners: Projects → Overview and My projects. Only ACTIVE partners (same rule as booking). */
@Controller('prm')
@UseGuards(AuthGuard)
@RequireActor('GROWTH_PARTNER')
export class PrmPartnerController {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly overview: PrmOverviewService,
    private readonly gpl: PrmGplService,
    private readonly review: PrmReviewService,
    private readonly closing: PrmClosingService,
    private readonly gpi: PrmGpiService,
    private readonly marks: PrmMarksService,
    private readonly consent: PrmConsentService,
  ) {}

  @Get('me')
  async me(@Auth() auth: PartnerContext) {
    await ensureActivePartner(this.pool, auth.partnerId);
    return this.overview.partnerOverview(auth.partnerId);
  }

  @Post('me/whatsapp')
  @HttpCode(200)
  async whatsapp(@Auth() auth: PartnerContext, @Body() body: Record<string, unknown>, @Meta() meta: RequestMeta) {
    await ensureActivePartner(this.pool, auth.partnerId);
    return this.overview.setWhatsapp(auth.partnerId, body ?? {}, meta);
  }

  @Get('deals')
  async deals(@Auth() auth: PartnerContext) {
    await ensureActivePartner(this.pool, auth.partnerId);
    return this.overview.partnerDeals(auth.partnerId);
  }

  @Get('deals/:id')
  async deal(@Auth() auth: PartnerContext, @Param('id') id: string) {
    await ensureActivePartner(this.pool, auth.partnerId);
    return this.review.partnerDetail(auth.partnerId, id);
  }

  @Post('deals/:id/withdraw')
  @HttpCode(200)
  async withdraw(@Auth() auth: PartnerContext, @Param('id') id: string, @Body() body: Record<string, unknown>, @Meta() meta: RequestMeta) {
    await ensureActivePartner(this.pool, auth.partnerId);
    return this.gpl.withdraw(auth.partnerId, id, body ?? {}, meta);
  }

  @Post('deals/:id/whatsapp')
  @HttpCode(200)
  async dealWhatsapp(@Auth() auth: PartnerContext, @Param('id') id: string, @Body() body: Record<string, unknown>, @Meta() meta: RequestMeta) {
    await ensureActivePartner(this.pool, auth.partnerId);
    return this.gpl.setDealWhatsapp(auth.partnerId, id, body ?? {}, meta);
  }

  // ---------- GPL form (Phase 2) ----------
  @Get('gpl/form-options')
  async formOptions(@Auth() auth: PartnerContext) {
    await ensureActivePartner(this.pool, auth.partnerId);
    return this.gpl.formOptions();
  }

  @Post('gpl')
  async createGpl(@Auth() auth: PartnerContext, @Body() body: Record<string, unknown>) {
    await ensureActivePartner(this.pool, auth.partnerId);
    return this.gpl.create(auth.partnerId, body ?? {});
  }

  @Patch('gpl/:id')
  async saveGpl(@Auth() auth: PartnerContext, @Param('id') id: string, @Body() body: Record<string, unknown>) {
    await ensureActivePartner(this.pool, auth.partnerId);
    return this.gpl.save(auth.partnerId, id, body ?? {});
  }

  @Delete('gpl/:id')
  @HttpCode(204)
  async deleteGpl(@Auth() auth: PartnerContext, @Param('id') id: string, @Meta() meta: RequestMeta) {
    await ensureActivePartner(this.pool, auth.partnerId);
    await this.gpl.deleteDraft(auth.partnerId, id, meta);
  }

  @Post('gpl/:id/files')
  @UseInterceptors(ONE_FILE('file'))
  async upload(@Auth() auth: PartnerContext, @Param('id') id: string, @Body() body: Record<string, unknown>, @UploadedFile() file: Upload | undefined) {
    await ensureActivePartner(this.pool, auth.partnerId);
    return this.gpl.upload(auth.partnerId, id, body ?? {}, file);
  }

  @Delete('gpl/:id/files/:fileId')
  @HttpCode(204)
  async removeFile(@Auth() auth: PartnerContext, @Param('id') id: string, @Param('fileId') fileId: string) {
    await ensureActivePartner(this.pool, auth.partnerId);
    await this.gpl.removeFile(auth.partnerId, id, fileId);
  }

  @Post('gpl/:id/submit')
  @HttpCode(200)
  async submit(@Auth() auth: PartnerContext, @Param('id') id: string, @Body() body: Record<string, unknown>, @Meta() meta: RequestMeta) {
    await ensureActivePartner(this.pool, auth.partnerId);
    return this.gpl.submit(auth.partnerId, id, body ?? {}, meta);
  }

  // ---------- go-ahead, bank details, payments (Phase 3) ----------
  @Post('deals/:id/confirm')
  @HttpCode(200)
  async confirm(@Auth() auth: PartnerContext, @Param('id') id: string, @Meta() meta: RequestMeta) {
    await ensureActivePartner(this.pool, auth.partnerId);
    return this.closing.confirm(auth.partnerId, id, meta);
  }

  // ---------- the landowner accepts SGK's accepted price by email code ----------
  @Post('deals/:id/landowner-code')
  @HttpCode(200)
  async landownerCode(@Auth() auth: PartnerContext, @Param('id') id: string, @Body() body: Record<string, unknown>) {
    await ensureActivePartner(this.pool, auth.partnerId);
    return this.consent.sendLandownerCode(auth.partnerId, id, body ?? {});
  }

  @Post('deals/:id/landowner-accept')
  @HttpCode(200)
  async landownerAccept(@Auth() auth: PartnerContext, @Param('id') id: string, @Body() body: Record<string, unknown>, @Meta() meta: RequestMeta) {
    await ensureActivePartner(this.pool, auth.partnerId);
    return this.consent.acceptLandownerCode(auth.partnerId, id, body ?? {}, meta);
  }

  @Get('me/bank')
  async bank(@Auth() auth: PartnerContext) {
    await ensureActivePartner(this.pool, auth.partnerId);
    return this.closing.bank(auth.partnerId);
  }

  @Put('me/bank')
  async setBank(@Auth() auth: PartnerContext, @Body() body: Record<string, unknown>, @Meta() meta: RequestMeta) {
    await ensureActivePartner(this.pool, auth.partnerId);
    return this.closing.setBank(auth.partnerId, body ?? {}, meta);
  }

  @Get('me/nominee')
  async nominee(@Auth() auth: PartnerContext) {
    await ensureActivePartner(this.pool, auth.partnerId);
    return this.marks.nominee(auth.partnerId);
  }

  @Put('me/nominee')
  async setNominee(@Auth() auth: PartnerContext, @Body() body: Record<string, unknown>, @Meta() meta: RequestMeta) {
    await ensureActivePartner(this.pool, auth.partnerId);
    return this.marks.setNominee(auth.partnerId, body ?? {}, meta);
  }

  @Get('payments')
  async payments(@Auth() auth: PartnerContext) {
    await ensureActivePartner(this.pool, auth.partnerId);
    const [commissions, bank, investments] = await Promise.all([
      this.closing.partnerCommissions(auth.partnerId), this.closing.bank(auth.partnerId), this.gpi.partnerInvestments(auth.partnerId),
    ]);
    return { commissions, bank, investments };
  }

  // ---------- GPI: choose a project and invest (Phase 4) ----------
  @Get('projects')
  async projects(@Auth() auth: PartnerContext) {
    await ensureActivePartner(this.pool, auth.partnerId);
    if (auth.demo) return { items: [] }; // app store reviewers never see real projects (0074)
    return this.gpi.publishedProjects();
  }

  @Get('projects/:id')
  async project(@Auth() auth: PartnerContext, @Param('id') id: string) {
    await ensureActivePartner(this.pool, auth.partnerId);
    if (auth.demo) throw new ApiError('NOT_FOUND');
    return this.gpi.publishedProject(id);
  }

  @Post('gpi')
  async createGpi(@Auth() auth: PartnerContext, @Body() body: Record<string, unknown>) {
    await ensureActivePartner(this.pool, auth.partnerId);
    return this.gpi.createGpi(auth.partnerId, body ?? {});
  }

  @Patch('gpi/:id')
  async saveGpi(@Auth() auth: PartnerContext, @Param('id') id: string, @Body() body: Record<string, unknown>) {
    await ensureActivePartner(this.pool, auth.partnerId);
    return this.gpi.saveGpi(auth.partnerId, id, body ?? {});
  }

  @Delete('gpi/:id')
  @HttpCode(204)
  async deleteGpi(@Auth() auth: PartnerContext, @Param('id') id: string, @Meta() meta: RequestMeta) {
    await ensureActivePartner(this.pool, auth.partnerId);
    await this.gpi.deleteGpi(auth.partnerId, id, meta);
  }

  // ---------- each investor accepts by email code ----------
  @Post('gpi/:id/co-investors/:coId/code')
  @HttpCode(200)
  async investorCode(@Auth() auth: PartnerContext, @Param('id') id: string, @Param('coId') coId: string) {
    await ensureActivePartner(this.pool, auth.partnerId);
    return this.consent.sendInvestorCode(auth.partnerId, id, coId);
  }

  @Post('gpi/:id/co-investors/:coId/accept')
  @HttpCode(200)
  async investorAccept(@Auth() auth: PartnerContext, @Param('id') id: string, @Param('coId') coId: string, @Body() body: Record<string, unknown>, @Meta() meta: RequestMeta) {
    await ensureActivePartner(this.pool, auth.partnerId);
    return this.consent.acceptInvestorCode(auth.partnerId, id, coId, body ?? {}, meta);
  }

  @Put('gpi/:id/co-investors')
  async coInvestors(@Auth() auth: PartnerContext, @Param('id') id: string, @Body() body: Record<string, unknown>) {
    await ensureActivePartner(this.pool, auth.partnerId);
    return this.gpi.setCoInvestors(auth.partnerId, id, body ?? {});
  }

  @Post('gpi/:id/files')
  @UseInterceptors(ONE_FILE('file'))
  async gpiUpload(@Auth() auth: PartnerContext, @Param('id') id: string, @Body() body: Record<string, unknown>, @UploadedFile() file: Upload | undefined) {
    await ensureActivePartner(this.pool, auth.partnerId);
    return this.gpi.uploadCoInvestorFile(auth.partnerId, id, body ?? {}, file);
  }

  @Delete('gpi/:id/files/:fileId')
  @HttpCode(204)
  async gpiRemoveFile(@Auth() auth: PartnerContext, @Param('id') id: string, @Param('fileId') fileId: string) {
    await ensureActivePartner(this.pool, auth.partnerId);
    await this.gpi.removeGpiFile(auth.partnerId, id, fileId);
  }

  @Post('gpi/:id/submit')
  @HttpCode(200)
  async gpiSubmit(@Auth() auth: PartnerContext, @Param('id') id: string, @Body() body: Record<string, unknown>, @Meta() meta: RequestMeta) {
    await ensureActivePartner(this.pool, auth.partnerId);
    return this.gpi.submitGpi(auth.partnerId, id, body ?? {}, meta);
  }
}

/** GP PRM for staff: the Review queue. Anyone who can see PRM (Admin, Sub Admin, MD, CEO, BDM, PRM teams). */
@Controller('prm/admin')
@UseGuards(AuthGuard)
@RequireActor('STAFF')
@RequirePermissions(PRM_PERMISSION.view)
export class PrmStaffController {
  constructor(
    private readonly overview: PrmOverviewService,
    private readonly review: PrmReviewService,
    private readonly closing: PrmClosingService,
    private readonly gpi: PrmGpiService,
    private readonly marks: PrmMarksService,
    private readonly consent: PrmConsentService,
  ) {}

  @Get('queue')
  queue(@Auth() auth: StaffContext, @Query() query: Record<string, unknown>) {
    return this.overview.queue(auth, query ?? {});
  }

  @Get('deals/:id')
  deal(@Auth() auth: StaffContext, @Param('id') id: string) {
    return this.review.staffDetail(auth, id);
  }

  @Post('deals/:id/kyc')
  @HttpCode(200)
  @RequirePermissions(PRM_PERMISSION.kycVerify)
  kyc(@Auth() auth: StaffContext, @Param('id') id: string, @Body() body: Record<string, unknown>, @Meta() meta: RequestMeta) {
    return this.review.checkKyc(auth, id, body ?? {}, meta);
  }

  @Post('deals/:id/internal-decision')
  @HttpCode(200)
  @RequirePermissions(PRM_PERMISSION.reviewInternal)
  @UseInterceptors(ONE_FILE('attachment'))
  internal(@Auth() auth: StaffContext, @Param('id') id: string, @Body() body: Record<string, unknown>, @UploadedFile() file: Upload | undefined, @Meta() meta: RequestMeta) {
    return this.review.internalDecision(auth, id, body ?? {}, file, meta);
  }

  @Put('deals/:id/legal')
  @RequirePermissions(PRM_PERMISSION.legalChecklist)
  legal(@Auth() auth: StaffContext, @Param('id') id: string, @Body() body: Record<string, unknown>, @Meta() meta: RequestMeta) {
    return this.review.saveLegal(auth, id, body ?? {}, meta);
  }

  @Post('deals/:id/legal-decision')
  @HttpCode(200)
  @RequirePermissions(PRM_PERMISSION.legalChecklist)
  @UseInterceptors(ONE_FILE('attachment'))
  legalDecision(@Auth() auth: StaffContext, @Param('id') id: string, @Body() body: Record<string, unknown>, @UploadedFile() file: Upload | undefined, @Meta() meta: RequestMeta) {
    return this.review.legalDecision(auth, id, body ?? {}, file, meta);
  }

  @Post('deals/:id/comments')
  @RequirePermissions(PRM_PERMISSION.legalChecklist)
  comment(@Auth() auth: StaffContext, @Param('id') id: string, @Body() body: Record<string, unknown>, @Meta() meta: RequestMeta) {
    return this.review.legalComment(auth, id, body ?? {}, meta);
  }

  // ---------- final approval to commission (Phase 3) ----------
  @Post('deals/:id/final-decision')
  @HttpCode(200)
  @RequirePermissions(PRM_PERMISSION.finalApprove)
  finalDecision(@Auth() auth: StaffContext, @Param('id') id: string, @Body() body: Record<string, unknown>, @Meta() meta: RequestMeta) {
    return this.closing.finalDecision(auth, id, body ?? {}, meta);
  }

  @Post('deals/:id/withdraw-go-ahead')
  @HttpCode(200)
  @RequirePermissions(PRM_PERMISSION.finalApprove)
  withdrawGoAhead(@Auth() auth: StaffContext, @Param('id') id: string, @Body() body: Record<string, unknown>, @Meta() meta: RequestMeta) {
    return this.closing.withdrawGoAhead(auth, id, body ?? {}, meta);
  }

  @Post('deals/:id/appointments')
  @RequirePermissions(PRM_PERMISSION.appointmentBook)
  bookVisit(@Auth() auth: StaffContext, @Param('id') id: string, @Body() body: Record<string, unknown>, @Meta() meta: RequestMeta) {
    return this.closing.bookVisit(auth, id, body ?? {}, meta);
  }

  @Post('deals/:id/appointments/:apptId/cancel')
  @HttpCode(200)
  @RequirePermissions(PRM_PERMISSION.appointmentBook)
  cancelVisit(@Auth() auth: StaffContext, @Param('id') id: string, @Param('apptId') apptId: string, @Meta() meta: RequestMeta) {
    return this.closing.cancelVisit(auth, id, apptId, meta);
  }

  /** The price agreed with the landowner in person (Admin, Sub Admin or Accounts; checked in the service). */
  @Post('deals/:id/accepted-price')
  @HttpCode(200)
  acceptedPrice(@Auth() auth: StaffContext, @Param('id') id: string, @Body() body: Record<string, unknown>, @Meta() meta: RequestMeta) {
    return this.consent.setAcceptedPrice(auth, id, body ?? {}, meta);
  }

  /** BDM coordination: a staff-only note, optionally sent to a team who are notified. */
  @Post('deals/:id/coordinate')
  @HttpCode(200)
  @RequirePermissions(PRM_PERMISSION.coordinate)
  coordinate(@Auth() auth: StaffContext, @Param('id') id: string, @Body() body: Record<string, unknown>, @Meta() meta: RequestMeta) {
    return this.consent.coordinate(auth, id, body ?? {}, meta);
  }

  @Post('deals/:id/advance')
  @HttpCode(200)
  @RequirePermissions(PRM_PERMISSION.recordPayments)
  @UseInterceptors(ONE_FILE('receipt'))
  advance(@Auth() auth: StaffContext, @Param('id') id: string, @Body() body: Record<string, unknown>, @UploadedFile() file: Upload | undefined, @Meta() meta: RequestMeta) {
    return this.closing.recordAdvance(auth, id, body ?? {}, file, meta);
  }

  @Post('deals/:id/milestones')
  @HttpCode(200)
  @RequirePermissions(PRM_PERMISSION.recordRegistration)
  @UseInterceptors(ONE_FILE('file'))
  milestone(@Auth() auth: StaffContext, @Param('id') id: string, @Body() body: Record<string, unknown>, @UploadedFile() file: Upload | undefined, @Meta() meta: RequestMeta) {
    return this.closing.recordMilestone(auth, id, body ?? {}, file, meta);
  }

  @Post('deals/:id/close')
  @HttpCode(200)
  @RequirePermissions(PRM_PERMISSION.close)
  close(@Auth() auth: StaffContext, @Param('id') id: string, @Body() body: Record<string, unknown>, @Meta() meta: RequestMeta) {
    return this.closing.close(auth, id, body ?? {}, meta);
  }

  @Post('deals/:id/payout')
  @HttpCode(200)
  @RequirePermissions(PRM_PERMISSION.commissionPayout)
  payout(@Auth() auth: StaffContext, @Param('id') id: string, @Body() body: Record<string, unknown>, @Meta() meta: RequestMeta) {
    return this.closing.payout(auth, id, body ?? {}, meta);
  }

  /** SGK paid the landowner their part of one investor phase payment (land deal screen). */
  @Post('deals/:id/landowner-payout')
  @HttpCode(200)
  @RequirePermissions(PRM_PERMISSION.commissionPayout)
  landownerPayout(@Auth() auth: StaffContext, @Param('id') id: string, @Body() body: Record<string, unknown>, @Meta() meta: RequestMeta) {
    return this.closing.landownerPayout(auth, id, body ?? {}, meta);
  }

  // ---------- investments (Phase 4) ----------
  @Put('deals/:id/schedule')
  @RequirePermissions(PRM_PERMISSION.scheduleManage)
  investmentSchedule(@Auth() auth: StaffContext, @Param('id') id: string, @Body() body: Record<string, unknown>, @Meta() meta: RequestMeta) {
    return this.gpi.setInvestmentSchedule(auth, id, body ?? {}, meta);
  }

  @Post('deals/:id/stage-payments')
  @HttpCode(200)
  @RequirePermissions(PRM_PERMISSION.recordPayments)
  @UseInterceptors(ONE_FILE('receipt'))
  stagePayment(@Auth() auth: StaffContext, @Param('id') id: string, @Body() body: Record<string, unknown>, @UploadedFile() file: Upload | undefined, @Meta() meta: RequestMeta) {
    return this.gpi.recordStagePayment(auth, id, body ?? {}, file, meta);
  }

  @Post('deals/:id/returns/:returnId/paid')
  @HttpCode(200)
  @RequirePermissions(PRM_PERMISSION.recordPayments)
  @UseInterceptors(ONE_FILE('proof'))
  returnPaid(@Auth() auth: StaffContext, @Param('id') id: string, @Param('returnId') returnId: string, @Body() body: Record<string, unknown>, @UploadedFile() file: Upload | undefined, @Meta() meta: RequestMeta) {
    return this.gpi.recordReturnPaid(auth, id, returnId, body ?? {}, file, meta);
  }

  /** ✗ / on hold / clear on the current physical step (permission of that step, checked in the service). */
  @Post('deals/:id/stage-mark')
  @HttpCode(200)
  @UseInterceptors(ONE_FILE('proof'))
  stageMark(@Auth() auth: StaffContext, @Param('id') id: string, @Body() body: Record<string, unknown>, @UploadedFile() file: Upload | undefined, @Meta() meta: RequestMeta) {
    return this.marks.mark(auth, id, body ?? {}, file, meta);
  }

  /** Record a partner's death with the certificate (Admin / Sub Admin): commission then goes to the nominee. */
  @Post('partners/:partnerId/death')
  @HttpCode(200)
  @RequirePermissions(PRM_PERMISSION.finalApprove)
  @UseInterceptors(ONE_FILE('file'))
  death(@Auth() auth: StaffContext, @Param('partnerId') partnerId: string, @Body() body: Record<string, unknown>, @UploadedFile() file: Upload | undefined, @Meta() meta: RequestMeta) {
    return this.marks.recordDeath(auth, partnerId, body ?? {}, file, meta);
  }
}

/** Investment projects (PRM screen designs: Admin → PRM → Investments). Seen by anyone with PRM; changed by the named permission. */
@Controller('prm/admin/projects')
@UseGuards(AuthGuard)
@RequireActor('STAFF')
@RequirePermissions(PRM_PERMISSION.view)
export class PrmProjectsController {
  constructor(private readonly gpi: PrmGpiService) {}

  @Get()
  list() {
    return this.gpi.listProjects();
  }

  @Get(':id')
  detail(@Auth() auth: StaffContext, @Param('id') id: string) {
    return this.gpi.projectDetail(auth, id);
  }

  @Post()
  @RequirePermissions(PRM_PERMISSION.projectsPublish)
  create(@Auth() auth: StaffContext, @Body() body: Record<string, unknown>, @Meta() meta: RequestMeta) {
    return this.gpi.createProject(auth, body ?? {}, meta);
  }

  @Patch(':id')
  @RequirePermissions(PRM_PERMISSION.projectsPublish)
  update(@Auth() auth: StaffContext, @Param('id') id: string, @Body() body: Record<string, unknown>, @Meta() meta: RequestMeta) {
    return this.gpi.updateProject(auth, id, body ?? {}, meta);
  }

  @Post(':id/status')
  @HttpCode(200)
  @RequirePermissions(PRM_PERMISSION.projectsPublish)
  status(@Auth() auth: StaffContext, @Param('id') id: string, @Body() body: Record<string, unknown>, @Meta() meta: RequestMeta) {
    return this.gpi.setProjectStatus(auth, id, body ?? {}, meta);
  }

  @Put(':id/schedule')
  @RequirePermissions(PRM_PERMISSION.scheduleManage)
  schedule(@Auth() auth: StaffContext, @Param('id') id: string, @Body() body: Record<string, unknown>, @Meta() meta: RequestMeta) {
    return this.gpi.setProjectSchedule(auth, id, body ?? {}, meta);
  }

  @Post(':id/files')
  @RequirePermissions(PRM_PERMISSION.projectsPublish)
  @UseInterceptors(ONE_FILE('file'))
  upload(@Auth() auth: StaffContext, @Param('id') id: string, @UploadedFile() file: Upload | undefined, @Meta() meta: RequestMeta) {
    return this.gpi.uploadProjectFile(auth, id, file, meta);
  }

  @Delete(':id/files/:fileId')
  @HttpCode(200)
  @RequirePermissions(PRM_PERMISSION.projectsPublish)
  removeFile(@Auth() auth: StaffContext, @Param('id') id: string, @Param('fileId') fileId: string, @Meta() meta: RequestMeta) {
    return this.gpi.removeProjectFile(auth, id, fileId, meta);
  }
}

/** PRM reports (prm.reports). */
@Controller('prm/admin/reports')
@UseGuards(AuthGuard)
@RequireActor('STAFF')
@RequirePermissions(PRM_PERMISSION.reports)
export class PrmReportsController {
  constructor(private readonly reports: PrmReportsService) {}

  @Get()
  run(@Query() query: Record<string, unknown>) {
    return this.reports.run(query ?? {});
  }
}

/** PRM settings: Admin only (prm.settings). */
@Controller('prm/settings')
@UseGuards(AuthGuard)
@RequireActor('STAFF')
@RequirePermissions(PRM_PERMISSION.settings)
export class PrmSettingsController {
  constructor(private readonly settings: PrmSettingsService) {}

  @Get()
  view() {
    return this.settings.view();
  }

  @Post('suggestions')
  addSuggestion(@Body() body: Record<string, unknown>, @Auth() auth: StaffContext, @Meta() meta: RequestMeta) {
    return this.settings.addSuggestion(body ?? {}, auth, meta);
  }

  @Patch('suggestions/:id')
  updateSuggestion(@Param('id') id: string, @Body() body: Record<string, unknown>, @Auth() auth: StaffContext, @Meta() meta: RequestMeta) {
    return this.settings.updateSuggestion(id, body ?? {}, auth, meta);
  }

  @Post('offices')
  addOffice(@Body() body: Record<string, unknown>, @Auth() auth: StaffContext, @Meta() meta: RequestMeta) {
    return this.settings.addOffice(body ?? {}, auth, meta);
  }

  @Patch('offices/:id')
  updateOffice(@Param('id') id: string, @Body() body: Record<string, unknown>, @Auth() auth: StaffContext, @Meta() meta: RequestMeta) {
    return this.settings.updateOffice(id, body ?? {}, auth, meta);
  }

  @Put('commission')
  commission(@Body() body: Record<string, unknown>, @Auth() auth: StaffContext, @Meta() meta: RequestMeta) {
    return this.settings.saveCommission(body ?? {}, auth, meta);
  }
}

/** A short-lived view link to one PRM file, for staff who can see PRM or the partner who owns the deal. */
@Controller('prm/files')
@UseGuards(AuthGuard)
export class PrmFilesController {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly files: PrmFilesService) {}

  @Get(':id/url')
  async url(@Param('id') id: string, @Auth() auth: AuthContext, @Meta() meta: RequestMeta) {
    if (auth.actorType === 'STAFF' && !auth.permissions.includes(PRM_PERMISSION.view)) throw new ApiError('FORBIDDEN');
    if (auth.actorType === 'GROWTH_PARTNER' && auth.demo) throw new ApiError('NOT_FOUND');
    if (auth.actorType === 'GROWTH_PARTNER') await ensureActivePartner(this.pool, auth.partnerId);
    return this.files.link(id, auth, meta);
  }
}
