import { Body, Controller, Get, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
import { PartnerContext, RequestMeta, StaffContext } from '../auth/auth-context';
import { Auth, AuthGuard, Meta, RequireActor, RequirePermissions } from '../auth/guards';
import { QrPassService } from './qr-pass.service';

/** The owning partner's QR pass (screen view only; no download — Q5). */
@Controller('bookings')
@UseGuards(AuthGuard)
@RequireActor('GROWTH_PARTNER')
export class PartnerQrController {
  constructor(private readonly qr: QrPassService) {}

  @Get(':referenceId/qr-pass')
  pass(@Auth() a: PartnerContext, @Param('referenceId') ref: string) {
    return this.qr.forPartner(a.partnerId, ref);
  }
}

/** Schema V1.2 §20.9 — verification for Admin and Reception through the existing checkin.create permission (Q3 = A). */
@Controller('reception/qr')
@UseGuards(AuthGuard)
@RequireActor('STAFF')
@RequirePermissions('checkin.create')
export class QrVerifyController {
  constructor(private readonly qr: QrPassService) {}

  @Post('verify')
  @HttpCode(200)
  verify(@Body() body: { qrPayload?: unknown }, @Auth() a: StaffContext, @Meta() m: RequestMeta) {
    return this.qr.verify(body?.qrPayload, a, m);
  }
}
