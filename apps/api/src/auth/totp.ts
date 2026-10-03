import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { authenticator } from 'otplib';

/** Authenticator-app second factor for staff (C11). Secrets are stored encrypted (AES-256-GCM). */
authenticator.options = { window: 1 };

export const TOTP_ISSUER = 'SGK Growth Partner';

export const generateTotpSecret = (): string => authenticator.generateSecret();
export const otpauthUri = (email: string, secret: string): string => authenticator.keyuri(email, TOTP_ISSUER, secret);
export const verifyTotp = (code: string, secret: string): boolean => /^\d{6}$/.test(code) && authenticator.check(code, secret);

export function encryptSecret(secret: string, key: Buffer): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), enc]);
}

export function decryptSecret(blob: Buffer, key: Buffer): string {
  const iv = blob.subarray(0, 12);
  const tag = blob.subarray(12, 28);
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(blob.subarray(28)), decipher.final()]).toString('utf8');
}
