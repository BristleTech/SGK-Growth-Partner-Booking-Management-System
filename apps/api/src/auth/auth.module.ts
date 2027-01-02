import { Global, Module } from '@nestjs/common';
import { AuthController } from './auth.controller';
import { DemoLoginController } from './demo-login.controller';
import { DemoLoginService } from './demo-login.service';
import { GpAuthService } from './gp-auth.service';
import { InvestorAuthService } from './investor-auth.service';
import { AuthGuard } from './guards';
import { OtpChallengeService } from './otp-challenge.service';
import { OtpDeliveryService } from './otp-delivery';
import { StaffPasswordResetService } from './staff-password-reset.service';
import { SessionService } from './session.service';
import { StaffAuthService } from './staff-auth.service';

@Global()
@Module({
  controllers: [AuthController, DemoLoginController],
  providers: [SessionService, DemoLoginService, GpAuthService, InvestorAuthService, StaffAuthService, StaffPasswordResetService, OtpDeliveryService, OtpChallengeService, AuthGuard],
  exports: [SessionService, InvestorAuthService, OtpDeliveryService, OtpChallengeService, AuthGuard],
})
export class AuthModule {}
