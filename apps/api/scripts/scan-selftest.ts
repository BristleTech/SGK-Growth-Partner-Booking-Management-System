/**
 * P3-20 — proves the upload scanner works end to end on a server: the API's own ClamAV client sends the standard
 * EICAR anti-virus test file (harmless by design; every scanner detects it) and a clean file to clamd, and expects
 * "FOUND" and "OK". Nothing is stored and no database is touched. Used by deploy/scripts/smoke-test.sh and CI.
 *
 * Usage: node dist/scripts/scan-selftest.js        (reads UPLOAD_SCAN_MODE / CLAMAV_HOST / CLAMAV_PORT like the API)
 * Exit 0 = scanner detects malware and passes clean files; 1 = wrong verdict; 2 = scanner unreachable / not configured.
 */
import { ClamdUploadScanner, ScannerUnavailableError } from '../src/files/upload-scanner';

/** The EICAR test string, assembled at run time so this source file is not itself flagged by scanners. */
export function eicar(): Buffer {
  return Buffer.from(['X5O!P%@AP[4\\PZX54(P^)7CC)7}', '$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!', '$H+H*'].join(''));
}

export async function selfTest(scanner: Pick<ClamdUploadScanner, 'scan'>): Promise<{ ok: boolean; detail: string }> {
  const bad = await scanner.scan(eicar());
  if (bad.clean) return { ok: false, detail: 'EICAR test file was NOT detected' };
  const good = await scanner.scan(Buffer.from('%PDF-1.4\nclean test document\n%%EOF\n'));
  if (!good.clean) return { ok: false, detail: `clean file was flagged (${good.signature ?? 'unknown'})` };
  return { ok: true, detail: `EICAR detected as ${bad.signature}; clean file passed` };
}

if (require.main === module) {
  const mode = process.env.UPLOAD_SCAN_MODE ?? 'clamav';
  if (mode !== 'clamav') {
    console.error('scan self-test: UPLOAD_SCAN_MODE is not "clamav"');
    process.exit(2);
  }
  const scanner = new ClamdUploadScanner(process.env.CLAMAV_HOST ?? '127.0.0.1', Number(process.env.CLAMAV_PORT ?? 3310), 30_000);
  selfTest(scanner).then(
    (r) => { console.log(`scan self-test: ${r.ok ? 'PASS' : 'FAIL'} — ${r.detail}`); process.exit(r.ok ? 0 : 1); },
    (e) => { console.error(`scan self-test: scanner unreachable (${e instanceof ScannerUnavailableError ? e.reason : 'error'})`); process.exit(2); },
  );
}
