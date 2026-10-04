import { Global, Module } from '@nestjs/common';
import { AvailabilityModule } from '../availability/availability.module';
import { QrPassService } from './qr-pass.service';
import { PartnerQrController, QrVerifyController } from './qr.controllers';

@Global()
@Module({
  imports: [AvailabilityModule],
  controllers: [PartnerQrController, QrVerifyController],
  providers: [QrPassService],
  exports: [QrPassService],
})
export class QrModule {}
