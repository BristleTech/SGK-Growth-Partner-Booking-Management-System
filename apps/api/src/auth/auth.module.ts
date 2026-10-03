import { Global, Module } from '@nestjs/common';
import { AuthController } from './auth.controller';
import { GpAuthService } from './gp-auth.service';
import { AuthGuard } from './guards';
import { OtpDeliveryService } from './otp-delivery';
import { SessionService } from './session.service';
import { StaffAuthService } from './staff-auth.service';

@Global()
@Module({
  controllers: [AuthController],
  providers: [SessionService, GpAuthService, StaffAuthService, OtpDeliveryService, AuthGuard],
  exports: [SessionService, OtpDeliveryService, AuthGuard],
})
export class AuthModule {}
