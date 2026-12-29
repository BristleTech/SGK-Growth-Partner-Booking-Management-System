import { Module } from '@nestjs/common';
import { PrmModule } from '../prm/prm.module';
import { IrmApprovalsService } from './irm-approvals.service';
import { IrmBankService } from './irm-bank.service';
import { IrmFilesService } from './irm-files.service';
import { IrmInvestorsService } from './irm-investors.service';
import { IrmLinkService } from './irm-link.service';
import { IrmMaterialsService } from './irm-materials.service';
import { IrmMeService } from './irm-me.service';
import { IrmPartnerService } from './irm-partner.service';
import { IrmRequestsService } from './irm-requests.service';
import { IrmMoneyService } from './irm-money.service';
import { IrmPayoutsService } from './irm-payouts.service';
import { IrmPipelineService } from './irm-pipeline.service';
import { IrmMediaProcessor } from './irm-media.processor';
import { IrmProofService } from './irm-proof.service';
import { IrmSettingsService } from './irm-settings.service';
import { IrmInvestorController, IrmMaterialsController, IrmPartnerController, IrmPipelineController, IrmProofController, IrmRequestsController, IrmStaffController } from './irm.controllers';

/**
 * IRM (Layer 3) — the investor portal and SGK's investor desk. Own schema (irm) and addresses (/investor, /irm/admin).
 * Investments, phases and returns stay in PRM; IRM adds the person (one account per PAN), per-investor money,
 * payouts with TDS, bank accounts and the investor's own screens. Phase 1: accounts, sign-in, money, payouts, bank.
 * Phase 2: project pipeline (templates, phases, milestones, revised dates) and the approvals tracker.
 * Phase 3: Project Managers and site proof (live photo / video with GPS, stamped, reviewed before investors see it).
 * Phase 5: investor requests (question, exit, transfer, nominee claim) and the Growth Partner's view in PRM.
 * Phase 4: material arrivals, quality records, reminders (jobs in JobsModule), payout advice and yearly statement PDFs.
 */
@Module({
  imports: [PrmModule],
  controllers: [IrmInvestorController, IrmStaffController, IrmPipelineController, IrmProofController, IrmMaterialsController, IrmRequestsController, IrmPartnerController],
  exports: [IrmProofService, IrmMediaProcessor],
  providers: [IrmLinkService, IrmRequestsService, IrmPartnerService, IrmMaterialsService, IrmProofService, IrmMediaProcessor, IrmPipelineService, IrmApprovalsService, IrmFilesService, IrmBankService, IrmMoneyService, IrmPayoutsService, IrmInvestorsService, IrmMeService, IrmSettingsService],
})
export class IrmModule {}
