import { Module } from '@nestjs/common';
import { PrmAdminController, PrmPartnerController } from './prm.controllers';
import { PrmDealsService } from './prm-deals.service';
import { PrmSettingsService } from './prm-settings.service';

/** GP PRM (Layer 2). Kept in its own module so booking code is not touched. */
@Module({ controllers: [PrmPartnerController, PrmAdminController], providers: [PrmDealsService, PrmSettingsService] })
export class PrmModule {}
