import { Inject, Injectable } from '@nestjs/common';
import { APP_CONFIG, AppConfig } from '../config/app-config';
import { createHmac } from 'node:crypto';
import { safeEqual } from '../common/crypto';

/** Short-lived signed links to private files. Viewing only: files are served inline, never as downloads (P3-17). */
export const FILE_LINK_SECONDS = 5 * 60;

interface LinkPayload {
  k: string;   // storage key
  m: string;   // mime type
  exp: number; // epoch seconds
}

@Injectable()
export class FileLinkService {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  private sign(body: string): string {
    return createHmac('sha256', this.config.sessionSigningKey).update(`file:${body}`).digest('base64url');
  }

  create(storageKey: string, mimeType: string): { url: string; expiresAt: string } {
    const exp = Math.floor(Date.now() / 1000) + FILE_LINK_SECONDS;
    const body = Buffer.from(JSON.stringify({ k: storageKey, m: mimeType, exp } satisfies LinkPayload)).toString('base64url');
    return { url: `/api/v1/files/${body}.${this.sign(body)}`, expiresAt: new Date(exp * 1000).toISOString() };
  }

  verify(token: string): LinkPayload | null {
    const [body, sig] = token.split('.');
    if (!body || !sig || !safeEqual(sig, this.sign(body))) return null;
    try {
      const p = JSON.parse(Buffer.from(body, 'base64url').toString()) as LinkPayload;
      return p.exp >= Math.floor(Date.now() / 1000) ? p : null;
    } catch {
      return null;
    }
  }
}
