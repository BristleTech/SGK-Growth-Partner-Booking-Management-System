import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { Pool, PoolClient } from 'pg';
import { AuditService } from '../audit/audit.service';
import { RequestMeta } from '../auth/auth-context';
import { OtpChallengeService } from '../auth/otp-challenge.service';
import { isDeliverableEmail } from '../auth/otp-delivery';
import { IssuedSession, SessionService } from '../auth/session.service';
import { normaliseIndianMobile } from '../common/mobile';
import { PG_POOL } from '../database/database.module';
import { ApiError } from '../errors/api-error';
import { FILE_STORAGE, FileStorage } from '../files/file-storage';
import { UPLOAD_SCANNER, UploadScanner } from '../files/upload-scanner';
import { PartnerSettings, SettingsService } from '../settings/settings.service';
import { AGREEMENT_VERSION, CONSENT_TEXT, REGISTRATION_DECLARATIONS } from './consent';
import {
  KYC_TYPES, KycType, PartnerFields, IDENTITY_DOC_SQL, REGISTRATION_DOC_TYPES, consentGiven, ticked, validatePartnerFields, validateRegistrationDetails,
} from './partner-input';
import { CheckedFile, checkUpload } from './uploads';

/** Phase 13: shown under the email field when a rejected partner tries to replace a verified address at resubmission. */
export const VERIFIED_EMAIL_LOCKED = "Your verified email address can't be changed here. To change it, contact SGK.";

export type UploadedFiles = Record<string, Array<{ buffer: Buffer; originalname: string; size: number }> | undefined>;

interface StoredDoc {
  id: string;
  type: KycType;
  key: string;
  file: CheckedFile;
}

/** Registration and resubmission (PRD §05–§08; founder decisions P3-1, P3-4, P3-5, P3-6, D02, D04, D05, D07). */
@Injectable()
export class RegistrationService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(FILE_STORAGE) private readonly storage: FileStorage,
    @Inject(UPLOAD_SCANNER) private readonly scanner: UploadScanner,
    private readonly settings: SettingsService,
    private readonly otp: OtpChallengeService,
    private readonly sessions: SessionService,
    private readonly audit: AuditService,
  ) {}

  private async categoryIds(): Promise<Set<number>> {
    const { rows } = await this.pool.query<{ id: number }>('SELECT id FROM master.categories');
    return new Set(rows.map((r) => r.id));
  }

  /**
   * P3-1 = B: same answer whether or not the number is registered; a code is sent only to new numbers (an email already
   * in use still gets the code; registration then ends with the same generic answer, as before).
   * Phase 13: the code is emailed to the address entered on the form; the challenge is bound to that address, so a
   * successful registration proves the partner controls it (email_verified_at). Only a single plain address is accepted.
   */
  async requestOtp(rawMobile: unknown, rawEmail: unknown, meta: RequestMeta) {
    const mobile = normaliseIndianMobile(rawMobile);
    if (!mobile) throw new ApiError('INVALID_MOBILE_FORMAT');
    const email = typeof rawEmail === 'string' ? rawEmail.trim() : '';
    if (!isDeliverableEmail(email)) throw new ApiError('VALIDATION_FAILED', { fields: { email: 'Enter a valid email address' } });
    const existing = await this.pool.query('SELECT 1 FROM partner.growth_partners WHERE mobile_e164 = $1', [mobile]);
    return this.otp.issue(mobile, 'GP_REGISTRATION', existing.rows.length === 0 ? email : null, meta, { targetHash: this.otp.targetHashFor(email) });
  }

  /** Checks the KYC files in the request. Returns the checked files by type, plus field errors. */
  private async checkKyc(files: UploadedFiles, s: PartnerSettings, errors: Record<string, string>, meta: RequestMeta, partnerId: string | null): Promise<Map<KycType, CheckedFile>> {
    const out = new Map<KycType, CheckedFile>();
    for (const t of KYC_TYPES) {
      const f = files[`kyc_${t}`]?.[0];
      if (!f) continue;
      try {
        out.set(t, await checkUpload(f, s.kycAllowedTypes, s.kycMaxBytes, this.scanner, 'KYC'));
      } catch (e) {
        errors[`kyc_${t}`] = await this.uploadError(e, `kyc_${t}`, f.originalname, meta, partnerId);
      }
    }
    return out;
  }

  private async checkProfileImage(files: UploadedFiles, s: PartnerSettings, errors: Record<string, string>, required: boolean, meta: RequestMeta, partnerId: string | null): Promise<CheckedFile | null> {
    const f = files.profileImage?.[0];
    if (!f) {
      if (required) errors.profileImage = 'Add a profile picture';
      return null;
    }
    try {
      return await checkUpload(f, s.profileImageAllowedTypes, s.profileImageMaxBytes, this.scanner, 'PROFILE');
    } catch (e) {
      errors.profileImage = await this.uploadError(e, 'profileImage', f.originalname, meta, partnerId);
      return null;
    }
  }

  /**
   * A rejected file becomes a field message. P3-20: a scanner outage aborts the whole request (503, nothing stored);
   * a file with malware is recorded in the security audit log (signature, hash, address) — the uploader sees only
   * the generic message.
   */
  private async uploadError(e: unknown, field: string, filename: string, meta: RequestMeta, partnerId: string | null): Promise<string> {
    if (e instanceof ApiError && e.code === 'UPLOAD_SCAN_UNAVAILABLE') throw e;
    if (e instanceof ApiError && e.code === 'FILE_REJECTED_BY_SCAN') {
      await this.audit.record({
        category: 'SECURITY', actorType: partnerId ? 'GROWTH_PARTNER' : 'PUBLIC', actorId: partnerId, action: 'UPLOAD_MALWARE_BLOCKED', entityType: 'upload',
        metadata: { field, filename: (filename || 'document').replace(/[^\w.\- ()]/g, '_').slice(0, 255), signature: e.details?.signature ?? null, sha256: e.details?.sha256 ?? null },
        ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
      });
    }
    return (e as Error).message;
  }

  private async storeAll(partnerId: string, docs: Map<KycType, CheckedFile>, profile: CheckedFile | null) {
    const stored: StoredDoc[] = [];
    let profileKey: string | null = null;
    try {
      for (const [type, file] of docs) {
        const id = randomUUID();
        const key = `kyc/${partnerId}/${id}`;
        await this.storage.put(key, file.content);
        stored.push({ id, type, key, file });
      }
      if (profile) {
        profileKey = `profile/${partnerId}/${randomUUID()}`;
        await this.storage.put(profileKey, profile.content);
      }
    } catch (e) {
      await this.discard(stored, profileKey);
      throw e;
    }
    return { stored, profileKey };
  }

  private async discard(stored: StoredDoc[], profileKey: string | null): Promise<void> {
    await Promise.all([...stored.map((d) => this.storage.delete(d.key)), profileKey ? this.storage.delete(profileKey) : Promise.resolve()]);
  }

  private async insertDocs(client: PoolClient, partnerId: string, stored: StoredDoc[], meta: RequestMeta, action: string): Promise<void> {
    for (const d of stored) {
      await client.query(
        `INSERT INTO partner.kyc_documents (id, growth_partner_id, document_type, storage_key, original_filename, mime_type, file_size_bytes, sha256)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [d.id, partnerId, d.type, d.key, d.file.originalFilename, d.file.mimeType, d.file.sizeBytes, d.file.sha256],
      );
      await this.audit.record({
        category: 'BUSINESS', actorType: 'GROWTH_PARTNER', actorId: partnerId, action, entityType: 'kyc_document', entityId: d.id,
        metadata: { partnerId, documentType: d.type, filename: d.file.originalFilename, sizeBytes: d.file.sizeBytes, sha256: d.file.sha256 },
        ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
      }, client);
    }
  }

  /** Registration form V2: the four required files (PAN, Aadhaar, bank proof, signature). */
  private async checkRegistrationDocs(files: UploadedFiles, s: PartnerSettings, errors: Record<string, string>, meta: RequestMeta): Promise<Map<KycType, CheckedFile>> {
    const out = new Map<KycType, CheckedFile>();
    for (const t of REGISTRATION_DOC_TYPES) {
      const f = files[`kyc_${t}`]?.[0];
      if (!f) {
        errors[`kyc_${t}`] = 'Please upload this file.';
        continue;
      }
      try {
        out.set(t, await checkUpload(f, s.kycAllowedTypes, s.kycMaxBytes, this.scanner, 'KYC'));
      } catch (e) {
        errors[`kyc_${t}`] = await this.uploadError(e, `kyc_${t}`, f.originalname, meta, null);
      }
    }
    return out;
  }

  /**
   * Registration form V2 (2026-12-08). Step 1: personal, address, professional, KYC, bank and nominee details.
   * Step 2: Terms of Engagement, NDA, signature and declaration. Then the emailed code (unchanged).
   * Age is worked out from the date of birth. Category stays (Bhargav, 2026-12-08).
   */
  async register(body: Record<string, unknown>, files: UploadedFiles, meta: RequestMeta): Promise<{ session: IssuedSession; partner: Record<string, unknown> }> {
    const s = await this.settings.partner();
    const extra = validateRegistrationDetails(body, s, normaliseIndianMobile);
    const { fields, errors } = validatePartnerFields({ ...body, age: extra.age === null ? '' : String(extra.age) }, s, await this.categoryIds());
    delete errors.age; // reported on the date of birth instead
    Object.assign(errors, extra.errors);
    const profile = await this.checkProfileImage(files, s, errors, true, meta, null);
    const docs = await this.checkRegistrationDocs(files, s, errors, meta);
    for (const k of Object.keys(REGISTRATION_DECLARATIONS)) if (!ticked(body, k)) errors[k] = 'Please tick to continue.';
    if (Object.keys(errors).length) throw new ApiError('VALIDATION_FAILED', { fields: errors });
    const details = extra.details;
    const consentText = Object.values(REGISTRATION_DECLARATIONS).join('\n');

    // Phase 13: the code must be the one emailed to THIS address (a code sent elsewhere counts as a wrong code).
    const { mobile } = await this.otp.check(body.challengeId, body.code, 'GP_REGISTRATION', meta, {
      channel: 'GP_REGISTRATION', failedAction: 'REGISTRATION_OTP_FAILED',
    }, { targetHash: this.otp.targetHashFor(fields.email) });

    // P3-1 = B: an existing mobile or email gives the same generic answer.
    const dup = await this.pool.query(
      'SELECT 1 FROM partner.growth_partners WHERE mobile_e164 = $1 OR lower(email) = lower($2) LIMIT 1',
      [mobile, fields.email],
    );
    if (dup.rows[0]) throw new ApiError('REGISTRATION_NOT_COMPLETED');

    const partnerId = randomUUID();
    const { stored, profileKey } = await this.storeAll(partnerId, docs, profile);
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      // company / designation / location are the partner's editable profile fields (D03): start them from the form
      await client.query(
        `INSERT INTO partner.growth_partners
           (id, full_name, mobile_e164, email, age, gender, category_id, category_other, profile_image_key, consent_given_at, consent_text,
            email_verified_at, company, designation, location)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, now(), $10, now(), $11, $12, $13)`,
        [partnerId, fields.fullName, mobile, fields.email, fields.age, fields.gender, fields.categoryId, fields.categoryOther, profileKey, consentText,
          details.organisation, details.designation, `${details.city}, ${details.state}`.slice(0, 200)],
      );
      await client.query(
        `INSERT INTO partner.registration_details
           (growth_partner_id, father_name, date_of_birth, alt_mobile_e164, address_line, city, district, state, pin_code, linkedin, website,
            qualification, organisation, designation, industry, experience, pan_number, aadhaar_last4, nominee_name, nominee_relation,
            nominee_mobile_e164, bank_declared_at, terms_accepted_at, nda_accepted_at, declared_at, agreement_version, reference)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, now(), now(), now(), now(), $22, $23)`,
        [partnerId, details.fatherName, details.dateOfBirth, details.altMobile, details.address, details.city, details.district, details.state,
          details.pinCode, details.linkedin, details.website, details.qualification, details.organisation, details.designation, details.industry,
          details.experience, details.panNumber, details.aadhaarLast4, details.nomineeName, details.nomineeRelation, details.nomineeMobile, AGREEMENT_VERSION,
          details.reference],
      );
      await this.audit.record({
        category: 'BUSINESS', actorType: 'GROWTH_PARTNER', actorId: partnerId, action: 'PARTNER_REGISTERED', entityType: 'growth_partner', entityId: partnerId,
        // The PAN and Aadhaar digits are kept out of the audit log; it records only that they were given.
        after: {
          ...fields, mobile, status: 'PENDING_ACTIVATION', kycStatus: 'SUBMITTED_AWAITING_REVIEW', kycDocumentTypes: stored.map((d) => d.type),
          city: details.city, state: details.state, organisation: details.organisation, designation: details.designation,
        },
        metadata: { consent: consentText, agreementVersion: AGREEMENT_VERSION, form: 'V2' }, ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
      }, client);
      await this.insertDocs(client, partnerId, stored, meta, 'KYC_UPLOADED');
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      await this.discard(stored, profileKey);
      if ((e as { code?: string }).code === '23505') throw new ApiError('REGISTRATION_NOT_COMPLETED');
      throw e;
    } finally {
      client.release();
    }
    const session = await this.sessions.create('GROWTH_PARTNER', partnerId, meta);
    await this.audit.record({
      category: 'SECURITY', actorType: 'GROWTH_PARTNER', actorId: partnerId, action: 'LOGIN_SUCCEEDED', entityType: 'growth_partner', entityId: partnerId,
      metadata: { channel: 'GP_REGISTRATION', sessionId: session.sessionId }, ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
    });
    return { session, partner: { id: partnerId, gpId: null, status: 'PENDING_ACTIVATION', kycStatus: 'SUBMITTED_AWAITING_REVIEW' } };
  }

  /** P3-6 = A: a rejected partner corrects everything except the mobile number. Limit: D07 (unlimited for now). */
  async resubmit(partnerId: string, body: Record<string, unknown>, files: UploadedFiles, meta: RequestMeta) {
    const s = await this.settings.partner();
    const cur = (await this.pool.query('SELECT * FROM partner.growth_partners WHERE id = $1', [partnerId])).rows[0];
    if (!cur || cur.status !== 'REJECTED') throw new ApiError('NOT_ALLOWED_IN_STATUS');
    if (s.resubmissionLimit !== null && cur.resubmission_count >= s.resubmissionLimit) throw new ApiError('NOT_ALLOWED_IN_STATUS', { reason: 'RESUBMISSION_LIMIT_REACHED' });

    const { fields, errors } = validatePartnerFields(body, s, await this.categoryIds());
    const profile = await this.checkProfileImage(files, s, errors, false, meta, partnerId);
    const newDocs = await this.checkKyc(files, s, errors, meta, partnerId);
    const removeRaw = body.removeKycTypes;
    const remove = new Set(
      (Array.isArray(removeRaw) ? removeRaw : typeof removeRaw === 'string' && removeRaw ? removeRaw.split(',') : [])
        .map((x) => String(x).trim())
        .filter((x): x is KycType => (KYC_TYPES as readonly string[]).includes(x)),
    );
    const currentDocs = (await this.pool.query<{ id: string; document_type: KycType }>(
      `SELECT id, document_type FROM partner.kyc_documents WHERE growth_partner_id = $1 AND is_current AND document_type IN ${IDENTITY_DOC_SQL}`, [partnerId],
    )).rows;
    const finalTypes = new Set<KycType>([...currentDocs.map((d) => d.document_type).filter((t) => !remove.has(t) || newDocs.has(t)), ...newDocs.keys()]);
    if (!Object.keys(errors).some((k) => k.startsWith('kyc_')) && finalTypes.size < s.kycMinDocumentTypes) {
      errors.kyc = `Keep or upload at least ${s.kycMinDocumentTypes} different identity documents`;
    }
    if (!consentGiven(body)) errors.consent = 'Please agree so SGK can verify your identity';
    // Phase 13: a VERIFIED email cannot be replaced here — it is where login codes go, and replacing it without proving
    // the new address could lock the partner out. (A "change my email" flow with its own verification is not built yet.)
    // An account without a verified email (none exist on new systems) may still correct it.
    if (cur.email_verified_at && !errors.email && String(cur.email).toLowerCase() !== fields.email.toLowerCase()) {
      errors.email = VERIFIED_EMAIL_LOCKED;
    }
    if (Object.keys(errors).length) throw new ApiError('VALIDATION_FAILED', { fields: errors });

    const dup = await this.pool.query('SELECT 1 FROM partner.growth_partners WHERE lower(email) = lower($1) AND id <> $2', [fields.email, partnerId]);
    if (dup.rows[0]) throw new ApiError('REGISTRATION_NOT_COMPLETED');

    const { stored, profileKey } = await this.storeAll(partnerId, newDocs, profile);
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const locked = await client.query('SELECT status FROM partner.growth_partners WHERE id = $1 FOR UPDATE', [partnerId]);
      if (locked.rows[0]?.status !== 'REJECTED') throw new ApiError('NOT_ALLOWED_IN_STATUS');
      for (const d of currentDocs) {
        if (!remove.has(d.document_type) && !newDocs.has(d.document_type)) continue;
        await client.query('UPDATE partner.kyc_documents SET is_current = false, replaced_at = now() WHERE id = $1', [d.id]);
        await this.audit.record({
          category: 'BUSINESS', actorType: 'GROWTH_PARTNER', actorId: partnerId, action: newDocs.has(d.document_type) ? 'KYC_REPLACED' : 'KYC_REMOVED',
          entityType: 'kyc_document', entityId: d.id, metadata: { partnerId, documentType: d.document_type },
          ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
        }, client);
      }
      await this.insertDocs(client, partnerId, stored, meta, 'KYC_UPLOADED');
      await client.query(
        `UPDATE partner.growth_partners SET full_name = $2, email = $3, age = $4, gender = $5, category_id = $6, category_other = $7,
                profile_image_key = COALESCE($8, profile_image_key), status = 'PENDING_ACTIVATION', kyc_status = 'RESUBMITTED_AWAITING_REVIEW',
                resubmission_count = resubmission_count + 1, consent_given_at = now(), consent_text = $9, updated_at = now()
          WHERE id = $1`,
        [partnerId, fields.fullName, fields.email, fields.age, fields.gender, fields.categoryId, fields.categoryOther, profileKey, CONSENT_TEXT],
      );
      await this.audit.record({
        category: 'BUSINESS', actorType: 'GROWTH_PARTNER', actorId: partnerId, action: 'PARTNER_RESUBMITTED', entityType: 'growth_partner', entityId: partnerId,
        before: snapshot(cur), after: { ...fields, status: 'PENDING_ACTIVATION', kycStatus: 'RESUBMITTED_AWAITING_REVIEW', kycDocumentTypes: [...finalTypes] },
        metadata: { resubmission: cur.resubmission_count + 1, consent: CONSENT_TEXT, profileImageReplaced: !!profileKey },
        ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
      }, client);
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      await this.discard(stored, profileKey);
      if ((e as { code?: string }).code === '23505') throw new ApiError('REGISTRATION_NOT_COMPLETED');
      throw e;
    } finally {
      client.release();
    }
    return { status: 'PENDING_ACTIVATION', kycStatus: 'RESUBMITTED_AWAITING_REVIEW' };
  }
}

function snapshot(p: Record<string, unknown>): Partial<PartnerFields> & { status: unknown; kycStatus: unknown } {
  return {
    fullName: p.full_name as string, email: p.email as string, age: p.age as number, gender: p.gender as string,
    categoryId: p.category_id as number, categoryOther: p.category_other as string | null, status: p.status, kycStatus: p.kyc_status,
  };
}
