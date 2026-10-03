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

  booking(): Promise<BookingSettings> {
    return loadBookingSettings((sql) => this.pool.query(sql));
  }

  partner(): Promise<PartnerSettings> {
    return loadPartnerSettings((sql) => this.pool.query(sql));
  }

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

/** Registration and KYC settings (D02, D04, D07, P3-5, PRD §06). */
export interface PartnerSettings {
  minAge: number;
  maxAge: number;
  kycAllowedTypes: string[];
  kycMaxBytes: number;
  kycMinDocumentTypes: number;
  resubmissionLimit: number | null;
  profileImageAllowedTypes: string[];
  profileImageMaxBytes: number;
}

export async function loadPartnerSettings(query: (sql: string) => Promise<{ rows: Array<{ key: string; value: unknown }> }>): Promise<PartnerSettings> {
  const { rows } = await query('SELECT key, value FROM platform.system_settings');
  const v = Object.fromEntries(rows.map((r) => [r.key, r.value])) as Record<string, unknown>;
  const need = (k: string) => {
    if (!(k in v)) throw new Error(`Setting ${k} is missing`);
    return v[k];
  };
  return {
    minAge: need('gp_min_age') as number,
    maxAge: need('gp_max_age') as number,
    kycAllowedTypes: need('kyc_allowed_file_types') as string[],
    kycMaxBytes: need('kyc_max_file_bytes') as number,
    kycMinDocumentTypes: need('kyc_min_document_types') as number,
    resubmissionLimit: need('gp_resubmission_limit') as number | null,
    profileImageAllowedTypes: need('profile_image_allowed_file_types') as string[],
    profileImageMaxBytes: need('profile_image_max_file_bytes') as number,
  };
}

/** Booking-policy settings (Phase 4: P4-5 to P4-9, D14). */
export interface BookingSettings {
  bookingWindowDays: number;
  minimumNoticeMinutes: number;
  workingDays: string[];
  officeHours: { open: string; close: string };
}

export async function loadBookingSettings(query: (sql: string) => Promise<{ rows: Array<{ key: string; value: unknown }> }>): Promise<BookingSettings> {
  const { rows } = await query("SELECT key, value FROM platform.system_settings WHERE key IN ('booking_window_days', 'minimum_notice_minutes', 'working_days', 'office_hours')");
  const v = Object.fromEntries(rows.map((r) => [r.key, r.value])) as Record<string, unknown>;
  for (const k of ['booking_window_days', 'minimum_notice_minutes', 'working_days', 'office_hours']) if (!(k in v)) throw new Error(`Setting ${k} is missing`);
  return {
    bookingWindowDays: v.booking_window_days as number,
    minimumNoticeMinutes: v.minimum_notice_minutes as number,
    workingDays: v.working_days as string[],
    officeHours: v.office_hours as { open: string; close: string },
  };
}
