import { appendFileSync } from 'node:fs';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { APP_CONFIG, AppConfig } from '../config/app-config';

/**
 * Test-mode OTP delivery only. No SMS is sent: the code is written to the server log
 * (and, if OTP_TEST_OUTBOX_FILE is set, to that file for automated browser tests).
 * Start-up refuses production until an SMS provider is chosen (Phase 9).
 */
@Injectable()
export class OtpDeliveryService {
  private readonly logger = new Logger('OtpDelivery[TEST MODE]');
  /** Last code per mobile, for automated tests in this process only. */
  readonly testOutbox = new Map<string, string>();

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  async send(mobileE164: string, code: string): Promise<void> {
    if (this.config.appEnv === 'production') throw new Error('Test-mode OTP delivery cannot run in production');
    this.testOutbox.set(mobileE164, code);
    this.logger.log(`OTP for ${mobileE164}: ${code}`);
    if (this.config.otpTestOutboxFile) appendFileSync(this.config.otpTestOutboxFile, `${mobileE164} ${code}\n`);
  }
}
