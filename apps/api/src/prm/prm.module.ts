import { Module } from '@nestjs/common';
import { PrmFilesController, PrmPartnerController, PrmProjectsController, PrmReportsController, PrmSettingsController, PrmStaffController } from './prm.controllers';
import { PrmClosingService } from './prm-closing.service';
import { PrmGpiService } from './prm-gpi.service';
import { PrmReportsService } from './prm-reports.service';
import { PrmMarksService } from './prm-marks.service';
import { PrmMoneyService } from './prm-money.service';
import { PrmConsentService } from './prm-consent.service';
import { PrmFilesService } from './prm-files.service';
import { PrmGplService } from './prm-gpl.service';
import { PrmOverviewService } from './prm-overview.service';
import { PrmReviewService } from './prm-review.service';
import { PrmSettingsService } from './prm-settings.service';

/**
 * GP PRM (Layer 2). Its own module, schema (prm) and API addresses (/api/v1/prm/...), so the booking code is not
 * touched. Phase 1: foundation (permissions, settings, files, Projects screens).
 * Phase 2: the GPL form and its review up to "Awaiting final approval".
 * Phase 3: final approval, go-ahead, office visits, advance / registration / agreement, close and commission.
 * Phase 4: investment projects, the GPI form with co-investors, payment stages and the return schedule.
 * Phase 5: reports and reminders.
 * 19 Dec 2026: commission follows the money: one line per investor phase payment received; landowner payouts.
 */
@Module({
  controllers: [PrmPartnerController, PrmStaffController, PrmProjectsController, PrmReportsController, PrmSettingsController, PrmFilesController],
  providers: [PrmSettingsService, PrmOverviewService, PrmFilesService, PrmGplService, PrmReviewService, PrmClosingService, PrmGpiService, PrmReportsService, PrmMarksService, PrmConsentService, PrmMoneyService],
  exports: [PrmSettingsService, PrmFilesService, PrmGpiService, PrmMoneyService], // IRM (Layer 3) records payments through PRM
})
export class PrmModule {}
