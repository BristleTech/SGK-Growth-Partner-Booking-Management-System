import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

/**
 * Private file storage. Phase 3 provides an encrypted local implementation for development and tests;
 * the production provider (P3-8) implements the same interface later.
 */
export interface FileStorage {
  put(key: string, content: Buffer): Promise<void>;
  get(key: string): Promise<Buffer>;
  delete(key: string): Promise<void>;
}

const KEY_RE = /^[a-z]+\/[0-9a-f-]{36}\/[0-9a-f-]{36}$/;

export class LocalEncryptedFileStorage implements FileStorage {
  private readonly root: string;
  constructor(root: string, private readonly key: Buffer) {
    this.root = resolve(root);
  }

  private path(key: string): string {
    if (!KEY_RE.test(key)) throw new Error('Invalid storage key');
    return join(this.root, `${key}.bin`);
  }

  async put(key: string, content: Buffer): Promise<void> {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const enc = Buffer.concat([cipher.update(content), cipher.final()]);
    const p = this.path(key);
    await mkdir(dirname(p), { recursive: true, mode: 0o700 });
    await writeFile(p, Buffer.concat([iv, cipher.getAuthTag(), enc]), { mode: 0o600 });
  }

  async get(key: string): Promise<Buffer> {
    const blob = await readFile(this.path(key));
    const decipher = createDecipheriv('aes-256-gcm', this.key, blob.subarray(0, 12));
    decipher.setAuthTag(blob.subarray(12, 28));
    return Buffer.concat([decipher.update(blob.subarray(28)), decipher.final()]);
  }

  async delete(key: string): Promise<void> {
    await rm(this.path(key), { force: true });
  }
}

export const FILE_STORAGE = Symbol('FILE_STORAGE');
