/** Identifies a file by its actual content (magic bytes), never by its name or the browser's claim (P3-5, D04). */
export type DetectedType = 'PDF' | 'JPEG' | 'PNG';

export const MIME: Record<DetectedType, string> = { PDF: 'application/pdf', JPEG: 'image/jpeg', PNG: 'image/png' };

export function detectFileType(buf: Buffer): DetectedType | null {
  if (buf.length >= 5 && buf.subarray(0, 5).toString('latin1') === '%PDF-') return 'PDF';
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'PNG';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'JPEG';
  return null;
}
