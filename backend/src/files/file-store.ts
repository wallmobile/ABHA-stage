import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import type { Env } from '../config/env';

/** Where file bytes live. The database row (Attachment) is the only index; keys are random and opaque. */
export interface FileStore {
  put(data: Buffer): Promise<{ key: string; sha256: string }>;
  get(key: string): Promise<Buffer>;
}
export const FILE_STORE = Symbol('FILE_STORE');

const MAGIC = Buffer.from('HMSF1');
const KEY_FORMAT = /^[0-9a-f-]{36}$/;

/**
 * Files on local disk, each encrypted with AES-256-GCM under a key derived from FILE_DATA_KEY (or, when that is
 * not set, ABDM_DATA_KEY with a separate derivation). The storage key is authenticated with the content, so a
 * file copied over another one's name fails to decrypt. A private object store can replace this class later
 * without touching callers.
 *
 * Layout: MAGIC(5) | IV(12) | TAG(16) | CIPHERTEXT.
 */
@Injectable()
export class LocalEncryptedFileStore implements FileStore {
  private readonly dir: string;
  private readonly key?: Buffer;

  constructor(config: ConfigService<Env, true>) {
    this.dir = resolve(config.get('FILE_STORAGE_DIR', { infer: true }));
    const raw = config.get('FILE_DATA_KEY', { infer: true }) ?? config.get('ABDM_DATA_KEY', { infer: true });
    if (raw) this.key = Buffer.from(hkdfSync('sha256', Buffer.from(raw, 'base64'), Buffer.alloc(0), 'hms:files:v1', 32));
  }

  private path(key: string) {
    if (!KEY_FORMAT.test(key)) throw new Error('Invalid storage key');
    return join(this.dir, key.slice(0, 2), key);
  }

  private requireKey(): Buffer {
    if (!this.key) throw new ServiceUnavailableException('File storage is not configured (set FILE_DATA_KEY)');
    return this.key;
  }

  async put(data: Buffer) {
    const secret = this.requireKey();
    const key = randomUUID();
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', secret, iv);
    cipher.setAAD(Buffer.from(key));
    const body = Buffer.concat([cipher.update(data), cipher.final()]);
    const file = this.path(key);
    await mkdir(dirname(file), { recursive: true });
    // Write then rename, so a crash never leaves a half-written file under the real name.
    const tmp = `${file}.${randomBytes(4).toString('hex')}.tmp`;
    await writeFile(tmp, Buffer.concat([MAGIC, iv, cipher.getAuthTag(), body]), { flag: 'wx' });
    await rename(tmp, file);
    return { key, sha256: createHash('sha256').update(data).digest('hex') };
  }

  async get(key: string) {
    const secret = this.requireKey();
    const raw = await readFile(this.path(key));
    if (!raw.subarray(0, 5).equals(MAGIC)) throw new Error('Unknown file format');
    const decipher = createDecipheriv('aes-256-gcm', secret, raw.subarray(5, 17));
    decipher.setAAD(Buffer.from(key));
    decipher.setAuthTag(raw.subarray(17, 33));
    return Buffer.concat([decipher.update(raw.subarray(33)), decipher.final()]);
  }
}

/** The file types accepted, recognised from their first bytes. Anything else is refused. */
export function detectContentType(data: Buffer): 'application/pdf' | 'image/png' | 'image/jpeg' | null {
  if (data.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  if (data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg';
  return null;
}

/** A file name safe to store and to put in a Content-Disposition header. */
export function safeFileName(name: string | undefined, contentType: string): string {
  const ext = { 'application/pdf': '.pdf', 'image/png': '.png', 'image/jpeg': '.jpg' }[contentType] ?? '';
  const base = (name ?? '').split(/[\\/]/).pop()!.normalize('NFKD').replace(/[^\w.\- ]+/g, '_').replace(/\s+/g, ' ').trim().slice(0, 100);
  const stem = base.replace(/\.[^.]*$/, '') || 'file';
  return `${stem}${ext}`;
}
