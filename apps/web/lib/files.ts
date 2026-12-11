/** Browser-side copy of the server's content check, so an invalid file shows "Invalid file" at once. The server decides. */
export type Kind = 'PDF' | 'JPEG' | 'PNG';
export const MAX_BYTES = 5 * 1024 * 1024;

export async function detectKind(file: File): Promise<Kind | null> {
  const b = new Uint8Array(await file.slice(0, 8).arrayBuffer());
  if (b.length >= 5 && String.fromCharCode(...b.slice(0, 5)) === '%PDF-') return 'PDF';
  if (b.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((v, i) => b[i] === v)) return 'PNG';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'JPEG';
  return null;
}

/** Turns a canvas into a JPEG file. */
export function canvasToJpeg(canvas: HTMLCanvasElement, name = 'photo.jpg'): Promise<File | null> {
  return new Promise((done) => canvas.toBlob((b) => done(b ? new File([b], name, { type: 'image/jpeg' }) : null), 'image/jpeg', 0.9));
}

/**
 * Redraws a camera photo as a JPEG at most `max` pixels on its longer side, so a phone photo (often over 5 MB,
 * sometimes HEIC) passes the size and type check. Returns the original file if the browser cannot decode it.
 */
export async function shrinkPhoto(file: File, max = 1200): Promise<File> {
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bmp.width * scale);
    canvas.height = Math.round(bmp.height * scale);
    canvas.getContext('2d')!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    bmp.close();
    return (await canvasToJpeg(canvas)) ?? file;
  } catch {
    return file;
  }
}

export async function checkFile(file: File, allowed: Kind[]): Promise<string | null> {
  if (file.size === 0) return 'This file is empty.';
  if (file.size > MAX_BYTES) return 'This file is larger than 5 MB.';
  const kind = await detectKind(file);
  if (!kind || !allowed.includes(kind)) return allowed.includes('PDF') ? 'Use a PDF, JPG or PNG file.' : 'Use a JPG or PNG image.';
  return null;
}
