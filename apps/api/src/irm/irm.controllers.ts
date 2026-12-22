import { Body, Controller, Get, HttpCode, Param, Post, Put, Query, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { InvestorContext, RequestMeta, StaffContext } from '../auth/auth-context';
import { Auth, AuthGuard, Meta, RequireActor, RequirePermissions } from '../auth/guards';
import { IrmBankService } from './irm-bank.service';
import { Upload } from './irm-files.service';
import { IrmInvestorsService } from './irm-investors.service';
import { IrmMeService } from './irm-me.service';
import { IrmMoneyService } from './irm-money.service';
import { IRM_PERMISSION } from './irm-permissions';
import { IrmPayoutsService } from './irm-payouts.service';
import { IrmSettingsService } from './irm-settings.service';

const ONE_FILE = (field: string) => FileInterceptor(field, { limits: { fileSize: 10 * 1024 * 1024, files: 1, fields: 20, fieldSize: 10_000 } });

/** The investor panel (/investor): only INVESTOR sessions, only their own data. */
@Controller('investor')
@UseGuards(AuthGuard)
@RequireActor('INVESTOR')
export class IrmInvestorController {
  constructor(private readonly me: IrmMeService, private readonly bank: IrmBankService, private readonly payouts: IrmPayoutsService) {}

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

  @Post('holdings/:holdingId/stages/:stageNo/default')
  @HttpCode(200)
  @RequirePermissions(IRM_PERMISSION.datesChange)
  markDefault(@Auth() a: StaffContext, @Param('holdingId') holdingId: string, @Param('stageNo') stageNo: string, @Body() body: Record<string, unknown>, @Meta() meta: RequestMeta) {
    return this.money.defaultStage(a, holdingId, Number(stageNo), body ?? {}, meta);
  }

  // ---------- A06 Payouts ----------
  @Get('payouts')
  @RequirePermissions(IRM_PERMISSION.view)
  payoutList(@Query() q: Record<string, unknown>) {
    return this.payouts.list(q ?? {});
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
