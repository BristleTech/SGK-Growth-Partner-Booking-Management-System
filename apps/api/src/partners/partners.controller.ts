import { Body, Controller, Get, HttpCode, Inject, Patch, Post, UploadedFiles, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileFieldsInterceptor } from '@nestjs/platform-express';
import { Response } from 'express';
import { Res } from '@nestjs/common';
import { APP_CONFIG, AppConfig } from '../config/app-config';
import { PartnerContext, RequestMeta } from '../auth/auth-context';
import { setSessionCookies } from '../auth/cookies';
import { Auth, AuthGuard, Meta, RequireActor } from '../auth/guards';
import { PartnerProfileService } from './partner-profile.service';
import { RateLimitGuard, RateLimited } from '../security/rate-limit';
import { RegistrationService, UploadedFiles as Files } from './registration.service';

/** Multipart fields for registration and resubmission. Hard ceiling 10 MB per file; the approved 5 MB limit is checked in code. */
const UPLOAD_FIELDS = FileFieldsInterceptor(
  [
    { name: 'profileImage', maxCount: 1 },
    { name: 'kyc_AADHAAR', maxCount: 1 },
    { name: 'kyc_PAN', maxCount: 1 },
    { name: 'kyc_DRIVING_LICENCE', maxCount: 1 },
    { name: 'kyc_VOTER_ID', maxCount: 1 },
    { name: 'kyc_BANK_PROOF', maxCount: 1 }, // registration V2
    { name: 'kyc_SIGNATURE', maxCount: 1 }, // registration V2
  ],
  { limits: { fileSize: 10 * 1024 * 1024, files: 7, fields: 60, fieldSize: 10_000 } },
);

/** Schema V1.2 §20.3 — Growth Partner registration, own profile and resubmission. */
@Controller('growth-partners')
export class PartnersController {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly registration: RegistrationService,
    private readonly profile: PartnerProfileService,
  ) {}

  @Post('register/request-otp')
  @UseGuards(RateLimitGuard)
  @RateLimited('registration-otp')
  @HttpCode(200)
  requestOtp(@Body() body: { mobile?: unknown; email?: unknown }, @Meta() meta: RequestMeta) {
    return this.registration.requestOtp(body?.mobile, body?.email, meta);
  }

  @Post('register')
  @UseGuards(RateLimitGuard)
  @RateLimited('registration-submit')
  @HttpCode(201)
  @UseInterceptors(UPLOAD_FIELDS)
  async register(@Body() body: Record<string, unknown>, @UploadedFiles() files: Files, @Meta() meta: RequestMeta, @Res({ passthrough: true }) res: Response) {
    const { session, partner } = await this.registration.register(body ?? {}, files ?? {}, meta);
    setSessionCookies(res, this.config.cookieSecure, session);
    return { partner, sessionExpiresAt: session.expiresAt.toISOString() };
  }

  @Get('me')
  @UseGuards(AuthGuard)
  @RequireActor('GROWTH_PARTNER')
  me(@Auth() auth: PartnerContext) {
    return this.profile.me(auth.partnerId);
  }

  @Patch('me')
  @UseGuards(AuthGuard)
  @RequireActor('GROWTH_PARTNER')
  update(@Auth() auth: PartnerContext, @Body() body: Record<string, unknown>, @Meta() meta: RequestMeta) {
    return this.profile.updateProfile(auth.partnerId, body ?? {}, meta);
  }

  @Post('me/resubmit')
  @HttpCode(200)
  @UseGuards(AuthGuard)
  @RequireActor('GROWTH_PARTNER')
  @UseInterceptors(UPLOAD_FIELDS)
  resubmit(@Auth() auth: PartnerContext, @Body() body: Record<string, unknown>, @UploadedFiles() files: Files, @Meta() meta: RequestMeta) {
    return this.registration.resubmit(auth.partnerId, body ?? {}, files ?? {}, meta);
  }
}
