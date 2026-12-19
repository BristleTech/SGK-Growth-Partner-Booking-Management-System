/** Identifies a file by its actual content (magic bytes), never by its name or the browser's claim (P3-5, D04). */
export type DetectedType = 'PDF' | 'JPEG' | 'PNG' | 'DOC' | 'DOCX';

export const MIME: Record<DetectedType, string> = {
  PDF: 'application/pdf', JPEG: 'image/jpeg', PNG: 'image/png',
  DOC: 'application/msword', DOCX: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};

/** GP PRM land documents may also be Word files. A .docx is a ZIP whose entries include word/document.xml. */
const OLE = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
function isDocx(buf: Buffer): boolean {
  if (buf.length < 30 || buf[0] !== 0x50 || buf[1] !== 0x4b || buf[2] !== 0x03 || buf[3] !== 0x04) return false;
  const head = buf.subarray(0, Math.min(buf.length, 64 * 1024)).toString('latin1');
  return head.includes('[Content_Types].xml') && head.includes('word/');
}

export function detectFileType(buf: Buffer): DetectedType | null {
  if (buf.length >= 5 && buf.subarray(0, 5).toString('latin1') === '%PDF-') return 'PDF';
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'PNG';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'JPEG';
  if (buf.length >= 8 && buf.subarray(0, 8).equals(OLE)) return 'DOC';
  if (isDocx(buf)) return 'DOCX';
  return null;
}
