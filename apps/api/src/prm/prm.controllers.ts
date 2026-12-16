import { Body, Controller, Get, HttpCode, Param, Patch, Post, Put, Query, UseGuards } from '@nestjs/common';
import { PartnerContext, RequestMeta, StaffContext } from '../auth/auth-context';
import { Auth, AuthGuard, Meta, RequireActor, RequirePermissions } from '../auth/guards';
import { PrmDealsService } from './prm-deals.service';
import { PrmSettingsService } from './prm-settings.service';

/** GP PRM — partner side (Phase 1: Projects home and the WhatsApp opt-in). Active partners only. */
@Controller('prm')
@UseGuards(AuthGuard)
@RequireActor('GROWTH_PARTNER')
export class PrmPartnerController {
  constructor(private readonly deals: PrmDealsService) {}

  @Get('home')
  home(@Auth() gp: PartnerContext) {
    return this.deals.partnerHome(gp);
  }

  @Put('whatsapp-preference')
  @HttpCode(200)
  whatsapp(@Body() body: Record<string, unknown>, @Auth() gp: PartnerContext, @Meta() meta: RequestMeta) {
    return this.deals.setWhatsappPreference(gp, body ?? {}, meta);
  }
}

/** GP PRM — staff side. Reading needs prm.view; changing settings needs prm.settings (Admin only). */
@Controller('admin/prm')
@UseGuards(AuthGuard)
@RequireActor('STAFF')
export class PrmAdminController {
  constructor(private readonly deals: PrmDealsService, private readonly settings: PrmSettingsService) {}

  @Get('deals')
  @RequirePermissions('prm.view')
  list(@Query() q: Record<string, unknown>) {
    return this.deals.staffList(q ?? {});
  }

  @Get('settings')
  @RequirePermissions('prm.view')
  read() {
    return this.settings.read();
  }

  @Post('settings/options')
  @RequirePermissions('prm.settings')
  addOption(@Body() b: Record<string, unknown>, @Auth() a: StaffContext, @Meta() m: RequestMeta) {
    return this.settings.addOption(b ?? {}, a, m);
  }

  @Patch('settings/options/:id')
  @RequirePermissions('prm.settings')
  updateOption(@Param('id') id: string, @Body() b: Record<string, unknown>, @Auth() a: StaffContext, @Meta() m: RequestMeta) {
    return this.settings.updateOption(id, b ?? {}, a, m);
  }

  @Post('settings/offices')
  @RequirePermissions('prm.settings')
  addOffice(@Body() b: Record<string, unknown>, @Auth() a: StaffContext, @Meta() m: RequestMeta) {
    return this.settings.addOffice(b ?? {}, a, m);
  }

  @Patch('settings/offices/:id')
  @RequirePermissions('prm.settings')
  updateOffice(@Param('id') id: string, @Body() b: Record<string, unknown>, @Auth() a: StaffContext, @Meta() m: RequestMeta) {
    return this.settings.updateOffice(id, b ?? {}, a, m);
  }

  @Post('settings/slabs')
  @RequirePermissions('prm.settings')
  addSlab(@Body() b: Record<string, unknown>, @Auth() a: StaffContext, @Meta() m: RequestMeta) {
    return this.settings.addSlab(b ?? {}, a, m);
  }

  @Patch('settings/slabs/:id')
  @RequirePermissions('prm.settings')
  updateSlab(@Param('id') id: string, @Body() b: Record<string, unknown>, @Auth() a: StaffContext, @Meta() m: RequestMeta) {
    return this.settings.updateSlab(id, b ?? {}, a, m);
  }

  @Put('settings/tds')
  @HttpCode(200)
  @RequirePermissions('prm.settings')
  setTds(@Body() b: Record<string, unknown>, @Auth() a: StaffContext, @Meta() m: RequestMeta) {
    return this.settings.setTds(b ?? {}, a, m);
  }
}
