import * as argon2 from 'argon2';
import { createHash, randomBytes } from 'node:crypto';
import { BadRequestException } from '@nestjs/common';

export const hashPassword = (plain: string) => argon2.hash(plain, { type: argon2.argon2id });
export const verifyPassword = (hash: string, plain: string) => argon2.verify(hash, plain);

// Verified against when the account doesn't exist, so response time doesn't reveal valid emails.
let dummyHash: Promise<string> | undefined;
export const getDummyHash = () => (dummyHash ??= hashPassword('not-a-real-password'));

export function assertStrongPassword(pw: string) {
  const ok = pw.length >= 12 && /[a-z]/.test(pw) && /[A-Z]/.test(pw) && /\d/.test(pw);
  if (!ok) {
    throw new BadRequestException('Password must be at least 12 characters and include upper-case, lower-case and a digit');
  }
}

/** Opaque high-entropy tokens; only their SHA-256 is stored. */
export const newOpaqueToken = () => randomBytes(48).toString('base64url');
export const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');
