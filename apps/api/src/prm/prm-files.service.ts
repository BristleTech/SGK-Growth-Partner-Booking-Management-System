import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Pool, PoolClient } from 'pg';
import { AuditService } from '../audit/audit.service';
import { AuthContext, RequestMeta } from '../auth/auth-context';
import { UUID_RE } from '../common/crypto';
import { PG_POOL } from '../database/database.module';
import { ApiError } from '../errors/api-error';
import { FILE_STORAGE, FileStorage } from '../files/file-storage';
import { FileLinkService } from '../files/file-links';
import { UPLOAD_SCANNER, UploadScanner } from '../files/upload-scanner';
import { checkUpload } from '../partners/uploads';
import { PRM_PERMISSION } from './prm-permissions';

export const PRM_FILE_KINDS = [
  'LAND_DOCUMENT', 'OWNER_PHOTO', 'OWNER_AADHAAR', 'OWNER_PAN', 'SITE_PHOTO', 'SELFIE',
  'CO_INVESTOR_PHOTO', 'CO_INVESTOR_AADHAAR', 'CO_INVESTOR_PAN', 'NOMINEE_PHOTO', 'NOMINEE_AADHAAR', 'NOMINEE_PAN',
  'RECEIPT', 'REGISTRATION_DOCUMENT', 'AGREEMENT', 'REVIEW_ATTACHMENT', 'PROJECT_DOCUMENT', 'DEATH_CERTIFICATE',
] as const;
export type PrmFileKind = (typeof PRM_FILE_KINDS)[number];

export const AADHAAR_KINDS: readonly PrmFileKind[] = ['OWNER_AADHAAR', 'CO_INVESTOR_AADHAAR', 'NOMINEE_AADHAAR'];
export const KYC_KINDS: readonly PrmFileKind[] = ['OWNER_PHOTO', 'OWNER_AADHAAR', 'OWNER_PAN', 'CO_INVESTOR_PHOTO', 'CO_INVESTOR_AADHAAR', 'CO_INVESTOR_PAN',
  'NOMINEE_PHOTO', 'NOMINEE_AADHAAR', 'NOMINEE_PAN'];

/** Accepted content per kind, checked from the file's own bytes (D04). Land documents may also be Word files. */
export function allowedTypes(kind: PrmFileKind): string[] {
  if (kind === 'LAND_DOCUMENT' || kind === 'PROJECT_DOCUMENT') return ['PDF', 'JPEG', 'PNG', 'DOC', 'DOCX'];
  if (kind === 'SITE_PHOTO' || kind === 'SELFIE' || kind === 'OWNER_PHOTO' || kind === 'CO_INVESTOR_PHOTO' || kind === 'NOMINEE_PHOTO') return ['JPEG', 'PNG'];
  return ['PDF', 'JPEG', 'PNG'];
}

export interface FileViewer {
  kind: 'STAFF' | 'PARTNER';
  permissions: string[];
  /** For a partner: is this their own deal or upload? */
  isOwner: boolean;
  /** For a partner: is the deal still an unsent draft (or the file not on a deal yet)? */
  isDraft: boolean;
}

/**
 * Who may open a PRM file (decision 3 as answered on 17 Dec 2026, PRM screen designs):
 * - Aadhaar images: only staff with "Verify KYC". Everyone else (MD, CEO, BDM, other staff, and the partner once the
 *   deal is submitted) sees the masked card with the last 4 digits; the image is never sent to them.
 * - Other files: staff who can see PRM, and the partner for their own deals.
 */
export function canOpen(fileKind: PrmFileKind, v: FileViewer): boolean {
  if (v.kind === 'STAFF') {
    if (fileKind === 'DEATH_CERTIFICATE') return v.permissions.includes(PRM_PERMISSION.finalApprove);
    if (AADHAAR_KINDS.includes(fileKind)) return v.permissions.includes(PRM_PERMISSION.kycVerify);
    return v.permissions.includes(PRM_PERMISSION.view);
  }
  if (!v.isOwner || fileKind === 'DEATH_CERTIFICATE') return false;
  if (AADHAAR_KINDS.includes(fileKind)) return v.isDraft;
  return true;
}

export interface StoredPrmFile { id: string; kind: PrmFileKind; originalFilename: string; sizeBytes: number; mimeType: string; sha256: string }

/** PRM files in the encrypted private store (same scanner, content check and view links as partner KYC). */
@Injectable()
export class PrmFilesService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(FILE_STORAGE) private readonly storage: FileStorage,
    @Inject(UPLOAD_SCANNER) private readonly scanner: UploadScanner,
    private readonly links: FileLinkService,
    private readonly audit: AuditService,
  ) {}

  private async limits(): Promise<{ landDoc: number; kyc: number }> {
    const { rows } = await this.pool.query<{ key: string; value: unknown }>(
      `SELECT key, value FROM platform.system_settings WHERE key IN ('prm_land_doc_max_bytes', 'prm_kyc_max_bytes')`,
    );
    const v = Object.fromEntries(rows.map((r) => [r.key, Number(r.value)]));
    return { landDoc: v.prm_land_doc_max_bytes, kyc: v.prm_kyc_max_bytes };
  }

  /**
   * Checks and stores one upload (used by the GPL and GPI forms from Phase 2). Size limit: 20 MB for land and project
   * documents, the KYC limit for everything else. The caller writes the row in its own transaction (client).
   */
  async store(
    client: PoolClient,
    input: {
      kind: PrmFileKind; file: { buffer: Buffer; originalname: string; size: number }; dealId: string | null; partnerId: string | null;
      uploadedBy: { type: 'GROWTH_PARTNER' | 'STAFF'; id: string }; aadhaarLast4?: string | null; docType?: string | null;
      capture?: { capturedAt: Date | null; latitude: number | null; longitude: number | null; accuracyM: number | null; isLive: boolean };
    },
  ): Promise<StoredPrmFile> {
    const lim = await this.limits();
    const max = input.kind === 'LAND_DOCUMENT' || input.kind === 'PROJECT_DOCUMENT' ? lim.landDoc : lim.kyc;
    if (input.file.size > max) {
      throw new ApiError('FILE_TOO_LARGE', { maxBytes: max }, `This file is larger than ${Math.round(max / 1048576)} MB.`);
    }
    const allowed = allowedTypes(input.kind);
    const checked = await checkUpload(input.file, allowed, max, this.scanner, 'PROFILE').catch((e) => {
      if (e instanceof ApiError && e.code === 'FILE_INVALID') {
        throw new ApiError('FILE_INVALID', { allowed }, `This file type is not accepted. Use ${allowed.join(', ')}.`);
      }
      throw e;
    });
    if (AADHAAR_KINDS.includes(input.kind) && !/^[0-9]{4}$/.test(input.aadhaarLast4 ?? '')) {
      throw new ApiError('VALIDATION_FAILED', { fields: { aadhaarLast4: 'Enter the last 4 digits of the Aadhaar number' } });
    }
    const id = randomUUID();
    const key = `prm/${input.dealId ?? input.partnerId ?? randomUUID()}/${id}`;
    await this.storage.put(key, checked.content);
    await client.query(
      `INSERT INTO prm.files (id, deal_id, growth_partner_id, kind, storage_key, mime_type, original_filename, size_bytes, sha256,
                              aadhaar_last4, captured_at, latitude, longitude, accuracy_m, is_live_capture, uploaded_by_type, uploaded_by_id, doc_type)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)`,
      [
        id, input.dealId, input.partnerId, input.kind, key, checked.mimeType, checked.originalFilename, checked.sizeBytes, checked.sha256,
        AADHAAR_KINDS.includes(input.kind) ? input.aadhaarLast4 : null,
        input.capture?.capturedAt ?? null, input.capture?.latitude ?? null, input.capture?.longitude ?? null, input.capture?.accuracyM ?? null,
        input.capture ? input.capture.isLive : null, input.uploadedBy.type, input.uploadedBy.id,
        input.kind === 'LAND_DOCUMENT' ? input.docType ?? null : null,
      ],
    );
    return { id, kind: input.kind, originalFilename: checked.originalFilename, sizeBytes: checked.sizeBytes, mimeType: checked.mimeType, sha256: checked.sha256 };
  }

  /** A 5-minute view-only link. Opening any KYC file is audited; opening a full Aadhaar is always logged by name. */
  async link(fileId: string, auth: AuthContext, meta: RequestMeta): Promise<{ url: string; expiresAt: string; mimeType: string }> {
    if (auth.actorType === 'INVESTOR') throw new ApiError('NOT_FOUND'); // investors open their files through /investor routes
    if (!UUID_RE.test(fileId)) throw new ApiError('NOT_FOUND');
    const { rows } = await this.pool.query(
      `SELECT f.id, f.kind, f.storage_key, f.mime_type, f.growth_partner_id, f.deal_id, d.growth_partner_id AS deal_partner, d.status AS deal_status, d.deal_code,
              (pr.status = 'PUBLISHED') AS published_project,
              (f.kind = 'LAND_DOCUMENT' AND EXISTS (SELECT 1 FROM prm.projects sp WHERE sp.source_deal_id = f.deal_id AND sp.status = 'PUBLISHED')) AS land_of_published
         FROM prm.files f LEFT JOIN prm.deals d ON d.id = f.deal_id LEFT JOIN prm.projects pr ON pr.id = f.project_id
        WHERE f.id = $1 AND f.removed_at IS NULL`,
      [fileId],
    );
    const f = rows[0];
    if (!f) throw new ApiError('NOT_FOUND');
    const viewer: FileViewer = auth.actorType === 'STAFF'
      ? { kind: 'STAFF', permissions: auth.permissions, isOwner: false, isDraft: false }
      : {
          kind: 'PARTNER', permissions: [],
          // Documents of a published investment project are open to every partner (never KYC: those are on deals).
          // So are the land documents of the land deal a published project was made from (never its KYC or photos).
          isOwner: (f.deal_partner ?? f.growth_partner_id) === auth.partnerId || (f.kind === 'PROJECT_DOCUMENT' && f.published_project === true)
            || f.land_of_published === true,
          isDraft: !f.deal_id || f.deal_status === 'DRAFT',
        };
    // A file that is not the partner's own is reported as not found, so its existence is not revealed.
    if (!canOpen(f.kind, viewer)) throw new ApiError(viewer.kind === 'PARTNER' && !viewer.isOwner ? 'NOT_FOUND' : 'FORBIDDEN');
    if (KYC_KINDS.includes(f.kind)) {
      await this.audit.record({
        category: 'BUSINESS', actorType: auth.actorType, actorId: auth.actorType === 'STAFF' ? auth.staffId : auth.partnerId,
        actorRole: auth.actorType === 'STAFF' ? auth.role : null,
        action: AADHAAR_KINDS.includes(f.kind) ? 'PRM_AADHAAR_OPENED' : 'PRM_KYC_ACCESSED',
        entityType: 'prm_file', entityId: f.id, metadata: { kind: f.kind, dealId: f.deal_id, dealCode: f.deal_code },
        ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
      });
    }
    return { ...this.links.create(f.storage_key, f.mime_type), mimeType: f.mime_type };
  }
}
