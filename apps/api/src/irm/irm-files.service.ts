import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Pool, PoolClient } from 'pg';
import { UUID_RE } from '../common/crypto';
import { PG_POOL } from '../database/database.module';
import { ApiError } from '../errors/api-error';
import { FILE_STORAGE, FileStorage } from '../files/file-storage';
import { FileLinkService } from '../files/file-links';
import { UPLOAD_SCANNER, UploadScanner } from '../files/upload-scanner';
import { checkUpload } from '../partners/uploads';
import { irmSettings } from './irm-book';

export type IrmFileKind = 'BANK_PROOF' | 'PAYOUT_RECEIPT';
export type Upload = { buffer: Buffer; originalname: string; size: number };

/** IRM files (bank proof, payout receipt) in the same encrypted store, with the same scanner and 5-minute view links. */
@Injectable()
export class IrmFilesService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(FILE_STORAGE) private readonly storage: FileStorage,
    @Inject(UPLOAD_SCANNER) private readonly scanner: UploadScanner,
    private readonly links: FileLinkService,
  ) {}

  async store(c: PoolClient, input: { kind: IrmFileKind; file: Upload; investorId: string; uploadedBy: { type: 'INVESTOR' | 'STAFF'; id: string } }): Promise<{ id: string; name: string }> {
    const max = (await irmSettings(c)).bankProofMaxBytes;
    if (input.file.size > max) throw new ApiError('FILE_TOO_LARGE', { maxBytes: max }, `This file is larger than ${Math.round(max / 1048576)} MB.`);
    const allowed = ['PDF', 'JPEG', 'PNG'];
    const checked = await checkUpload(input.file, allowed, max, this.scanner, 'PROFILE').catch((e) => {
      if (e instanceof ApiError && e.code === 'FILE_INVALID') throw new ApiError('FILE_INVALID', { allowed }, 'This file type is not accepted. Use PDF, JPEG or PNG.');
      throw e;
    });
    const id = randomUUID();
    const key = `irm/${input.investorId}/${id}`;
    await this.storage.put(key, checked.content);
    await c.query(
      `INSERT INTO irm.files (id, investor_id, kind, storage_key, mime_type, original_filename, size_bytes, sha256, uploaded_by_type, uploaded_by_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [id, input.investorId, input.kind, key, checked.mimeType, checked.originalFilename, checked.sizeBytes, checked.sha256, input.uploadedBy.type, input.uploadedBy.id]);
    return { id, name: checked.originalFilename };
  }

  /** A view link for an IRM file; `investorId` limits it to that investor's own files (404 otherwise). */
  async link(fileId: string, investorId: string | null) {
    if (!UUID_RE.test(fileId)) throw new ApiError('NOT_FOUND');
    const f = (await this.pool.query('SELECT storage_key, mime_type, investor_id FROM irm.files WHERE id = $1', [fileId])).rows[0];
    if (!f || (investorId && f.investor_id !== investorId)) throw new ApiError('NOT_FOUND');
    return { ...this.links.create(f.storage_key, f.mime_type), mimeType: f.mime_type };
  }
}
