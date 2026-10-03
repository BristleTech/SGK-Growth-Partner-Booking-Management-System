import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, UseGuards } from '@nestjs/common';
import { RequestMeta, StaffContext } from '../auth/auth-context';
import { Auth, AuthGuard, Meta, RequireActor, RequirePermissions } from '../auth/guards';
import { BookingSettingsService } from './booking-settings.service';

/** Schema V1.2 §20.8 — settings and holidays (settings.manage). */
@Controller('admin')
@UseGuards(AuthGuard)
@RequireActor('STAFF')
@RequirePermissions('settings.manage')
export class BookingSettingsController {
  constructor(private readonly svc: BookingSettingsService) {}

  @Get('settings')
  get() {
    return this.svc.get();
  }

  @Put('settings')
  update(@Body() body: Record<string, unknown>, @Auth() auth: StaffContext, @Meta() meta: RequestMeta) {
    return this.svc.update(body ?? {}, auth, meta);
  }

  @Get('holidays')
  holidays() {
    return this.svc.holidays();
  }

  @Post('holidays')
  @HttpCode(201)
  add(@Body() body: Record<string, unknown>, @Auth() auth: StaffContext, @Meta() meta: RequestMeta) {
    return this.svc.addHoliday(body ?? {}, auth, meta);
  }

  @Delete('holidays/:id')
  @HttpCode(204)
  async remove(@Param('id') id: string, @Auth() auth: StaffContext, @Meta() meta: RequestMeta): Promise<void> {
    await this.svc.removeHoliday(id, auth, meta);
  }
}
