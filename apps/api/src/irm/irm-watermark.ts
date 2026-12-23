import { PDFDocument, StandardFonts, degrees, rgb } from 'pdf-lib';
import sharp from 'sharp';

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[ch]!));

/**
 * A view-only copy of a document for an investor (FR-APR-03): the text "SGK · view only · <investor> · <date>" is
 * printed diagonally across every page (PDF) or burned into the picture (JPEG / PNG). The original stays private.
 */
export async function watermark(content: Buffer, mimeType: string, line: string): Promise<{ body: Buffer; mimeType: string }> {
  if (mimeType === 'application/pdf') {
    const doc = await PDFDocument.load(content, { ignoreEncryption: true });
    const font = await doc.embedFont(StandardFonts.HelveticaBold);
    for (const page of doc.getPages()) {
      const { width, height } = page.getSize();
      const size = Math.max(12, Math.min(width, height) / 22);
      const w = font.widthOfTextAtSize(line, size);
      for (const f of [0.3, 0.7]) {
        page.drawText(line, {
          x: width / 2 - (w / 2) * Math.cos(Math.PI / 6), y: height * f - (w / 2) * Math.sin(Math.PI / 6),
          size, font, color: rgb(0.75, 0.1, 0.1), opacity: 0.28, rotate: degrees(30),
        });
      }
    }
    return { body: Buffer.from(await doc.save()), mimeType: 'application/pdf' };
  }
  const img = sharp(content).rotate();
  const meta = await img.metadata();
  const width = meta.autoOrient?.width ?? meta.width ?? 1200;
  const height = meta.autoOrient?.height ?? meta.height ?? 900;
  const size = Math.max(16, Math.round(Math.min(width, height) / 22));
  const svg = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
       <g fill="rgba(190,25,25,0.32)" font-family="DejaVu Sans, Arial, sans-serif" font-weight="700" font-size="${size}" text-anchor="middle">
         <text x="${width / 2}" y="${height * 0.33}" transform="rotate(-30 ${width / 2} ${height * 0.33})">${esc(line)}</text>
         <text x="${width / 2}" y="${height * 0.72}" transform="rotate(-30 ${width / 2} ${height * 0.72})">${esc(line)}</text>
       </g>
     </svg>`);
  const body = await img.composite([{ input: svg, top: 0, left: 0 }]).jpeg({ quality: 85 }).toBuffer();
  return { body, mimeType: 'image/jpeg' };
}
