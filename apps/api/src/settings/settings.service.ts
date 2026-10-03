import { Inject, Injectable } from '@nestjs/common';
import { Pool } from 'pg';
import { PG_POOL } from '../database/database.module';

/** Login settings approved by the founder (P2-2, P2-3, P2-4, C11), stored in platform.system_settings. */
export interface AuthSettings {
  otpTtlSeconds: number;
  otpMaxAttempts: number;
  otpResendCooldownSeconds: number;
  otpLockoutMinutes: number;
  gpSessionDays: number;
  staffSessionHours: number;
  staffInactivityMinutes: number;
  staffPasswordMinLength: number;
  staffMaxFailedLogins: number;
  staffLockoutMinutes: number;
  staffSecondFactorRoles: string[];
}

@Injectable()
export class SettingsService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  async auth(): Promise<AuthSettings> {
    const { rows } = await this.pool.query<{ key: string; value: unknown }>('SELECT key, value FROM platform.system_settings');
    const v = Object.fromEntries(rows.map((r) => [r.key, r.value])) as Record<string, unknown>;
    const num = (k: string): number => {
      if (typeof v[k] !== 'number') throw new Error(`Setting ${k} is missing`);
      return v[k] as number;
    };
    return {
      otpTtlSeconds: num('otp_ttl_seconds'),
      otpMaxAttempts: num('otp_max_attempts'),
      otpResendCooldownSeconds: num('otp_resend_cooldown_seconds'),
      otpLockoutMinutes: num('otp_lockout_minutes'),
      gpSessionDays: num('gp_session_days'),
      staffSessionHours: num('staff_session_hours'),
      staffInactivityMinutes: num('staff_inactivity_minutes'),
      staffPasswordMinLength: num('staff_password_min_length'),
      staffMaxFailedLogins: num('staff_max_failed_logins'),
      staffLockoutMinutes: num('staff_lockout_minutes'),
      staffSecondFactorRoles: (v['staff_second_factor_roles'] as string[]) ?? [],
    };
  }
}
