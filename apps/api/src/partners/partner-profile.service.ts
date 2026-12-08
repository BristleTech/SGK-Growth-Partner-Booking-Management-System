import { Inject, Injectable } from '@nestjs/common';
import { Pool } from 'pg';
import { AuditService } from '../audit/audit.service';
import { RequestMeta } from '../auth/auth-context';
import { PG_POOL } from '../database/database.module';
import { ApiError } from '../errors/api-error';
import { FileLinkService } from '../files/file-links';
import { SettingsService } from '../settings/settings.service';
import { KYC_TYPES } from './partner-input';

const IDENTITY_TYPES: readonly string[] = KYC_TYPES;
const PROFILE_LIMITS = { company: 120, designation: 120, location: 200 } as const;

/** The partner's own record (PRD §09). Partners see their KYC status and count, never the files. */
@Injectable()
export class PartnerProfileService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly links: FileLinkService,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
  ) {}

  async me(partnerId: string) {
    const { rows } = await this.pool.query(
      `SELECT p.*, c.label AS category_label FROM partner.growth_partners p JOIN master.categories c ON c.id = p.category_id WHERE p.id = $1`,
      [partnerId],
    );
    const p = rows[0];
    if (!p) throw new ApiError('NOT_FOUND');
    const docs = (await this.pool.query(
      `SELECT document_type, verification_status FROM partner.kyc_documents WHERE growth_partner_id = $1 AND is_current ORDER BY document_type`,
      [partnerId],
    )).rows;
    const s = await this.settings.partner();
    return {
      id: p.id,
      gpId: p.gp_id,
      fullName: p.full_name,
      mobile: p.mobile_e164,
      email: p.email,
      emailVerified: !!p.email_verified_at, // Phase 13: a verified email is where login codes go; it is locked at resubmission
      age: p.age,
      gender: p.gender,
      categoryId: p.category_id,
      categoryLabel: p.category_label,
      categoryOther: p.category_other,
      company: p.company,
      designation: p.designation,
      location: p.location,
      status: p.status,
      kycStatus: p.kyc_status,
      kycDocumentCount: docs.filter((d) => IDENTITY_TYPES.includes(d.document_type)).length, // identity documents only
      kycDocuments: docs.map((d) => ({ documentType: d.document_type, status: d.verification_status })),
      registeredAt: p.registered_at.toISOString(),
      activatedAt: p.activated_at ? p.activated_at.toISOString() : null,
      rejectionReason: p.status === 'REJECTED' ? p.rejection_reason : null,
      resubmissionCount: p.resubmission_count,
      canResubmit: p.status === 'REJECTED' && (s.resubmissionLimit === null || p.resubmission_count < s.resubmissionLimit),
      profileImageUrl: profileImageUrl(this.links, p.profile_image_key),
    };
  }

  /** D03: company, designation and location are the editable profile-only fields. */
  async updateProfile(partnerId: string, body: Record<string, unknown>, meta: RequestMeta) {
    const errors: Record<string, string> = {};
    const next: Record<string, string | null> = {};
    for (const [k, max] of Object.entries(PROFILE_LIMITS)) {
      if (body[k] === undefined) continue;
      if (body[k] !== null && typeof body[k] !== 'string') {
        errors[k] = 'Must be text';
        continue;
      }
      const v = typeof body[k] === 'string' ? (body[k] as string).trim() : '';
      if (v.length > max) errors[k] = `Use at most ${max} characters`;
      next[k] = v || null;
    }
    const extra = Object.keys(body).filter((k) => !(k in PROFILE_LIMITS));
    if (extra.length) errors[extra[0]] = 'This field cannot be changed here';
    if (Object.keys(errors).length) throw new ApiError('VALIDATION_FAILED', { fields: errors });
    if (!Object.keys(next).length) return this.me(partnerId);
    const before = (await this.pool.query('SELECT company, designation, location FROM partner.growth_partners WHERE id = $1', [partnerId])).rows[0];
    const sets = Object.keys(next).map((k, i) => `${k} = $${i + 2}`).join(', ');
    await this.pool.query(`UPDATE partner.growth_partners SET ${sets}, updated_at = now() WHERE id = $1`, [partnerId, ...Object.values(next)]);
    await this.audit.record({
      category: 'BUSINESS', actorType: 'GROWTH_PARTNER', actorId: partnerId, action: 'PROFILE_UPDATED', entityType: 'growth_partner', entityId: partnerId,
      before, after: { ...before, ...next }, ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
    });
    return this.me(partnerId);
  }
}

/** Signed, short-lived link to a private profile picture; its type is read from the file itself. */
export function profileImageUrl(links: FileLinkService, key: string | null): string | null {
  return key && /^profile\//.test(key) ? links.create(key, 'auto').url : null;
}
