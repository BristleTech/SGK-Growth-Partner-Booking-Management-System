import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';

/**
 * Burns the proof stamp into site photos and videos (FR-PROOF-06, Architecture §5 step 8):
 *   line 1  "<project> · 14 Dec 2026, 10:42 AM IST"
 *   line 2  "13.2468° N, 77.7122° E · ±8 m · R. Prakash (PM)"
 *   line 3  only on gallery files: the time and place are those of the upload, not of the shot
 * Photos: sharp, longest side at most 2,560 px, JPEG, a dark panel at the bottom.
 * Videos: ffmpeg, H.264 720p MP4 (AAC audio), the same lines drawn at the bottom. ffmpeg comes from FFMPEG_PATH or
 * the PATH (the API Docker image installs it with fonts-dejavu-core); the font from IRM_STAMP_FONT or a known path.
 */
export interface StampLines { line1: string; line2: string; line3?: string }

const IST = 'Asia/Kolkata';
export function stampLines(p: { projectName: string; capturedAt: Date; lat: number; lng: number; accuracyM: number; byName: string; byRole: string; fromGallery?: boolean }): StampLines {
  const when = new Intl.DateTimeFormat('en-IN', { timeZone: IST, day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true })
    .format(p.capturedAt).replace(/\b(am|pm)\b/, (m) => m.toUpperCase());
  const lat = `${Math.abs(p.lat).toFixed(4)}° ${p.lat >= 0 ? 'N' : 'S'}`;
  const lng = `${Math.abs(p.lng).toFixed(4)}° ${p.lng >= 0 ? 'E' : 'W'}`;
  return { line1: `${p.projectName} · ${when} IST`, line2: `${lat}, ${lng} · ±${Math.round(p.accuracyM)} m · ${p.byName} (${p.byRole})`, ...(p.fromGallery ? { line3: 'From gallery · time and GPS of upload' } : {}) };
}

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[ch]!));

/** A stamped JPEG; throws if the file is not a picture sharp can read. */
export async function stampPhoto(content: Buffer, lines: StampLines): Promise<{ body: Buffer; width: number; height: number }> {
  const base = await sharp(content, { failOn: 'error' }).rotate().resize({ width: 2560, height: 2560, fit: 'inside', withoutEnlargement: true }).toBuffer({ resolveWithObject: true });
  const { width, height } = base.info;
  const size = Math.max(14, Math.round(Math.min(width, height) / 38));
  const panel = Math.round(size * (lines.line3 ? 4.7 : 3.4));
  const svg = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${panel}">
       <rect width="100%" height="100%" fill="#000" fill-opacity="0.58"/>
       <text x="${size}" y="${Math.round(size * 1.45)}" font-family="DejaVu Sans, Arial, Helvetica, sans-serif" font-size="${size}" font-weight="700" fill="#fff">${esc(lines.line1)}</text>
       <text x="${size}" y="${Math.round(size * 2.75)}" font-family="DejaVu Sans, Arial, Helvetica, sans-serif" font-size="${Math.round(size * 0.9)}" fill="#fff">${esc(lines.line2)}</text>${lines.line3 ? `
       <text x="${size}" y="${Math.round(size * 4.05)}" font-family="DejaVu Sans, Arial, Helvetica, sans-serif" font-size="${Math.round(size * 0.9)}" fill="#fff">${esc(lines.line3)}</text>` : ''}
     </svg>`);
  const body = await sharp(base.data).composite([{ input: svg, top: height - panel, left: 0 }]).jpeg({ quality: 84, mozjpeg: true }).toBuffer();
  return { body, width, height };
}

export const ffmpegPath = () => process.env.FFMPEG_PATH || 'ffmpeg';

/** The font file ffmpeg draws with. */
export function stampFont(): string | null {
  const candidates = [process.env.IRM_STAMP_FONT, '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf', '/usr/share/fonts/dejavu/DejaVuSans.ttf', 'C:/Windows/Fonts/arial.ttf', '/System/Library/Fonts/Supplemental/Arial.ttf'];
  return candidates.find((f): f is string => !!f && existsSync(f)) ?? null;
}

/** Escapes a value for an ffmpeg filter option (':' '\' and quotes). */
const filterValue = (s: string) => s.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'");

function run(cmd: string, args: string[], timeoutMs: number): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { windowsHide: true });
    let stderr = '';
    const t = setTimeout(() => { p.kill('SIGKILL'); reject(new Error('ffmpeg timed out')); }, timeoutMs);
    p.stderr.on('data', (d: Buffer) => { stderr = (stderr + d.toString()).slice(-20_000); });
    p.on('error', (e) => { clearTimeout(t); reject(e); });
    p.on('close', (code) => { clearTimeout(t); resolve({ code: code ?? 1, stderr }); });
  });
}

const seconds = (h: string, m: string, s: string) => Number(h) * 3600 + Number(m) * 60 + Number(s);

/**
 * A stamped H.264 720p MP4. Throws Error('NOT_A_VIDEO') when ffmpeg cannot read it and Error('TOO_LONG') when it runs
 * over maxSeconds. Returns the duration in seconds (read from the input, or from the encode when the phone's WebM has none).
 */
export async function stampVideo(content: Buffer, lines: StampLines, maxSeconds: number): Promise<{ body: Buffer; durationS: number }> {
  const font = stampFont();
  if (!font) throw new Error('No font for the video stamp: set IRM_STAMP_FONT');
  const dir = await mkdtemp(join(tmpdir(), 'irm-stamp-'));
  try {
    const input = join(dir, 'in');
    const out = join(dir, 'out.mp4');
    await writeFile(input, content);
    await writeFile(join(dir, 'l1.txt'), lines.line1);
    await writeFile(join(dir, 'l2.txt'), lines.line2);
    if (lines.line3) await writeFile(join(dir, 'l3.txt'), lines.line3);
    const draw = (file: string, size: string, y: string) =>
      `drawtext=fontfile='${filterValue(font)}':textfile='${filterValue(join(dir, file))}':fontsize='${size}':fontcolor=white:x=16:y='${y}':box=1:boxcolor=black@0.58:boxborderw=6`;
    // Sized by the shorter side, so the time and GPS also fit on an upright phone video.
    const [big, small] = ['min(w,h)/30', 'min(w,h)/34'];
    const vf = [`scale=-2:'min(720,ih)'`, 'setsar=1', ...(lines.line3
      ? [draw('l1.txt', big, `h-${small}*2-th-48`), draw('l2.txt', small, `h-${small}-th-30`), draw('l3.txt', small, 'h-th-12')]
      : [draw('l1.txt', big, 'h-th*2-30'), draw('l2.txt', small, 'h-th-12')])].join(',');
    const r = await run(ffmpegPath(), [
      '-hide_banner', '-y', '-i', input, '-t', String(maxSeconds + 1), '-vf', vf,
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '26', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '96k', '-movflags', '+faststart', out,
    ], 10 * 60_000);
    const inDur = /Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/.exec(r.stderr);
    const times = [...r.stderr.matchAll(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/g)];
    const encoded = times.length ? seconds(times[times.length - 1][1], times[times.length - 1][2], times[times.length - 1][3]) : 0;
    if (r.code !== 0 || !times.length) throw new Error('NOT_A_VIDEO');
    const durationS = inDur ? seconds(inDur[1], inDur[2], inDur[3]) : encoded;
    if (durationS > maxSeconds + 0.5 || encoded > maxSeconds + 0.5) throw new Error('TOO_LONG');
    return { body: await readFile(out), durationS: Math.round(durationS * 10) / 10 };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** True when ffmpeg can be started (health of the media pipeline; tests skip video stamping without it). */
export async function ffmpegAvailable(): Promise<boolean> {
  try { return (await run(ffmpegPath(), ['-version'], 10_000)).code === 0; } catch { return false; }
}

/** Haversine distance in metres between two points (geofence check, BR-PROOF-01). */
export function distanceM(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6_371_000;
  const rad = (d: number) => (d * Math.PI) / 180;
  const a = Math.sin(rad(lat2 - lat1) / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lng2 - lng1) / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.min(1, Math.sqrt(a))));
}
