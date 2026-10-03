import { createHash } from 'node:crypto';
import { ApiError } from '../errors/api-error';
import { DetectedType, MIME, detectFileType } from '../files/file-type';
import { UploadScanner } from '../files/upload-scanner';

export interface CheckedFile {
  content: Buffer;
  mimeType: string;
  originalFilename: string;
  sizeBytes: number;
  sha256: string;
}

/**
 * Checks an upload by its real content (D04, P3-5). Anything that fails is rejected and never stored.
 * The virus-scan hook runs here (P3-20).
 */
export async function checkUpload(
  file: { buffer: Buffer; originalname: string; size: number },
  allowed: string[],
  maxBytes: number,
  scanner: UploadScanner,
  kind: 'KYC' | 'PROFILE',
): Promise<CheckedFile> {
  if (file.size > maxBytes) throw new ApiError(kind === 'KYC' ? 'KYC_FILE_TOO_LARGE' : 'FILE_TOO_LARGE');
  const detected = detectFileType(file.buffer);
  if (!detected || !allowed.includes(detected) || file.size === 0) throw new ApiError(kind === 'KYC' ? 'KYC_FILE_INVALID' : 'FILE_INVALID');
  const scan = await scanner.scan(file.buffer, file.originalname);
  if (!scan.clean) throw new ApiError(kind === 'KYC' ? 'KYC_FILE_INVALID' : 'FILE_INVALID', { reason: 'SCAN_FAILED' });
  return {
    content: file.buffer,
    mimeType: MIME[detected as DetectedType],
    originalFilename: (file.originalname || 'document').replace(/[^\w.\- ()]/g, '_').slice(0, 255),
    sizeBytes: file.size,
    sha256: createHash('sha256').update(file.buffer).digest('hex'),
  };
}
