import { Module } from '@nestjs/common';
import { PrmModule } from '../prm/prm.module';
import { IrmBankService } from './irm-bank.service';
import { IrmFilesService } from './irm-files.service';
import { IrmInvestorsService } from './irm-investors.service';
import { IrmMeService } from './irm-me.service';
import { IrmMoneyService } from './irm-money.service';
import { IrmPayoutsService } from './irm-payouts.service';
import { IrmSettingsService } from './irm-settings.service';
import { IrmInvestorController, IrmStaffController } from './irm.controllers';

/**
 * IRM (Layer 3) — the investor portal and SGK's investor desk. Own schema (irm) and addresses (/investor, /irm/admin).
 * Investments, phases and returns stay in PRM; IRM adds the person (one account per PAN), per-investor money,
 * payouts with TDS, bank accounts and the investor's own screens. Phase 1: accounts, sign-in, money, payouts, bank.
 */
@Module({
  imports: [PrmModule],
  controllers: [IrmInvestorController, IrmStaffController],
  providers: [IrmFilesService, IrmBankService, IrmMoneyService, IrmPayoutsService, IrmInvestorsService, IrmMeService, IrmSettingsService],
})
export class IrmModule {}
