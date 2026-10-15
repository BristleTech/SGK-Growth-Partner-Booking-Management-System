import { Socket, createConnection } from 'node:net';

/**
 * Malware scanning of uploads (P3-20). Every KYC document and profile picture is scanned BEFORE it is stored.
 *
 * - Servers (staging, production) use ClamAV's clamd over TCP (INSTREAM); the address is on 127.0.0.1 only.
 * - Fail closed: if the scanner cannot be reached, times out or reports an error, the upload is refused (503) and
 *   nothing is stored. A file is accepted only on an explicit "OK" from clamd.
 * - Development and test may run without a scanner ("none").
 */
export interface ScanResult {
  clean: boolean;
  /** clamd's signature name when malware was found, e.g. "Win.Test.EICAR_HDB-1". Never shown to the uploader. */
  signature?: string;
}

export interface UploadScanner {
  /** Resolves with the verdict, or rejects with ScannerUnavailableError. */
  scan(content: Buffer, filename: string): Promise<ScanResult>;
}

export class ScannerUnavailableError extends Error {
  constructor(readonly reason: string) {
    super(`Upload scanner unavailable: ${reason}`);
  }
}

/** Development / test only (the configuration refuses it on servers). */
export class NoScanUploadScanner implements UploadScanner {
  async scan(): Promise<ScanResult> {
    return { clean: true };
  }
}

const CHUNK = 64 * 1024;

export class ClamdUploadScanner implements UploadScanner {
  constructor(private readonly host: string, private readonly port: number, private readonly timeoutMs: number) {}

  scan(content: Buffer): Promise<ScanResult> {
    return new Promise<ScanResult>((resolve, reject) => {
      let settled = false;
      let reply = '';
      const done = (fn: () => void) => {
        if (settled) return;
        settled = true;
        socket.destroy();
        fn();
      };
      const fail = (reason: string) => done(() => reject(new ScannerUnavailableError(reason)));
      const socket: Socket = createConnection({ host: this.host, port: this.port });
      socket.setTimeout(this.timeoutMs, () => fail('timeout'));
      socket.on('error', (e: NodeJS.ErrnoException) => fail(e.code ?? 'connection error'));
      socket.on('data', (d) => {
        reply += d.toString('utf8');
        if (reply.includes('\0')) done(() => {
          const r = parseReply(reply);
          if (r) resolve(r); else reject(new ScannerUnavailableError('unexpected reply'));
        });
      });
      socket.on('end', () => {
        if (settled) return;
        const r = reply ? parseReply(reply) : null;
        if (r) done(() => resolve(r)); else fail('connection closed without a verdict');
      });
      socket.on('connect', () => {
        socket.write('zINSTREAM\0');
        for (let i = 0; i < content.length; i += CHUNK) {
          const part = content.subarray(i, i + CHUNK);
          const len = Buffer.alloc(4);
          len.writeUInt32BE(part.length);
          socket.write(len);
          socket.write(part);
        }
        socket.write(Buffer.alloc(4)); // zero-length chunk: end of stream
      });
    });
  }
}

/** "stream: OK" → clean; "stream: <signature> FOUND" → malware; anything else (incl. "... ERROR") → null (fail closed). */
export function parseReply(raw: string): ScanResult | null {
  const line = raw.replace(/\0[\s\S]*$/, '').trim();
  if (/^stream: OK$/.test(line)) return { clean: true };
  const m = /^stream: (.+) FOUND$/.exec(line);
  if (m) return { clean: false, signature: m[1].slice(0, 200) };
  return null;
}

export const UPLOAD_SCANNER = Symbol('UPLOAD_SCANNER');
