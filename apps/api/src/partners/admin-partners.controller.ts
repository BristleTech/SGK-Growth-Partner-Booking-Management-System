import { Body, Controller, Get, HttpCode, Param, Post, Query, UseGuards } from '@nestjs/common';
import { RequestMeta, StaffContext } from '../auth/auth-context';
import { Auth, AuthGuard, Meta, RequireActor, RequirePermissions } from '../auth/guards';
import { AdminPartnersService } from './admin-partners.service';

/** Schema V1.2 §20.8 — Admin Growth Partner review. No per-document verify endpoint (P3-2 = A). */
@Controller('admin/growth-partners')
@UseGuards(AuthGuard)
@RequireActor('STAFF')
export class AdminPartnersController {
  constructor(private readonly partners: AdminPartnersService) {}

  @Get()
  @RequirePermissions('partner.view')
  list(@Query() q: Record<string, unknown>) {
    return this.partners.list(q);
  }

  @Get(':id')
  @RequirePermissions('partner.view')
  detail(@Param('id') id: string) {
    return this.partners.detail(id);
  }

  @Get(':id/kyc/:docId/url')
  @RequirePermissions('kyc.view')
  kycUrl(@Param('id') id: string, @Param('docId') docId: string, @Auth() auth: StaffContext, @Meta() meta: RequestMeta) {
    return this.partners.kycLink(id, docId, auth, meta);
  }

  @Post(':id/activate')
  @HttpCode(200)
  @RequirePermissions('partner.activate')
  activate(@Param('id') id: string, @Body() body: Record<string, unknown>, @Auth() auth: StaffContext, @Meta() meta: RequestMeta) {
    return this.partners.activate(id, body ?? {}, auth, meta);
  }

  @Post(':id/deactivate')
  @HttpCode(200)
  @RequirePermissions('partner.activate')
  deactivate(@Param('id') id: string, @Body() body: Record<string, unknown>, @Auth() auth: StaffContext, @Meta() meta: RequestMeta) {
    return this.partners.deactivate(id, body ?? {}, auth, meta);
  }

  @Post(':id/reactivate')
  @HttpCode(200)
  @RequirePermissions('partner.activate')
  reactivate(@Param('id') id: string, @Body() body: Record<string, unknown>, @Auth() auth: StaffContext, @Meta() meta: RequestMeta) {
    return this.partners.reactivate(id, body ?? {}, auth, meta);
  }

  @Post(':id/reject')
  @HttpCode(200)
  @RequirePermissions('partner.reject')
  reject(@Param('id') id: string, @Body() body: Record<string, unknown>, @Auth() auth: StaffContext, @Meta() meta: RequestMeta) {
    return this.partners.reject(id, body ?? {}, auth, meta);
  }
}
