import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { RequestMeta, StaffContext } from '../auth/auth-context';
import { Auth, AuthGuard, Meta, RequireActor, RequirePermissions } from '../auth/guards';
import { StaffService } from './staff.service';

/** Schema V1.2 §20.8 — Admin with staff.manage only. */
@Controller('admin/staff')
@UseGuards(AuthGuard)
@RequireActor('STAFF')
@RequirePermissions('staff.manage')
export class StaffController {
  constructor(private readonly staff: StaffService) {}

  @Get()
  async list() {
    return { items: await this.staff.list() };
  }

  /** The PRM actions an Admin can tick per person (GP PRM, migration 0049), with their descriptions. */
  @Get('prm-permissions')
  async prmPermissions() {
    return { items: await this.staff.grantablePermissionList() };
  }

  @Post()
  create(@Body() body: Record<string, unknown>, @Auth() auth: StaffContext, @Meta() meta: RequestMeta) {
    return this.staff.create(body ?? {}, auth, meta);
  }

  @Patch(':id')
  update(@Param('id') id: string, @Body() body: Record<string, unknown>, @Auth() auth: StaffContext, @Meta() meta: RequestMeta) {
    return this.staff.update(id, body ?? {}, auth, meta);
  }

  /** Admin only (staff.manage): Sub Admins never have it. Keeps history; see StaffService.remove. */
  @Delete(':id')
  @HttpCode(200)
  remove(@Param('id') id: string, @Auth() auth: StaffContext, @Meta() meta: RequestMeta) {
    return this.staff.remove(id, auth, meta);
  }
}
