import { Module } from '@nestjs/common';
import { AdminPartnersController } from './admin-partners.controller';
import { AdminPartnersService } from './admin-partners.service';
import { PartnerProfileService } from './partner-profile.service';
import { PartnersController } from './partners.controller';
import { ReferenceController } from './reference.controller';
import { RegistrationService } from './registration.service';

@Module({
  controllers: [PartnersController, AdminPartnersController, ReferenceController],
  providers: [RegistrationService, PartnerProfileService, AdminPartnersService],
})
export class PartnersModule {}
