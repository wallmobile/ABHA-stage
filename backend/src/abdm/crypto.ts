import { constants, createCipheriv, createDecipheriv, createHmac, createPublicKey, hkdfSync, publicEncrypt, randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { AbdmSettings } from './settings';

/** Encryption of ABHA data at rest. Separate keys are derived for encryption and for lookup hashes. */
@Injectable()
export class FieldCrypto {
  constructor(private readonly settings: AbdmSettings) {}

  private key(purpose: 'encrypt' | 'index'): Buffer {
    this.settings.assertEnabled();
    return Buffer.from(hkdfSync('sha256', this.settings.dataKey!, Buffer.alloc(0), `abdm:${purpose}:v1`, 32));
  }

  encrypt(plain: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key('encrypt'), iv);
    const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return ['v1', iv.toString('base64'), cipher.getAuthTag().toString('base64'), data.toString('base64')].join('.');
  }

  decrypt(stored: string): string {
    const [version, iv, tag, data] = stored.split('.');
    if (version !== 'v1') throw new Error('Unknown ciphertext version');
    const decipher = createDecipheriv('aes-256-gcm', this.key('encrypt'), Buffer.from(iv, 'base64'));
    decipher.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8');
  }

  encryptJson(v: unknown): string {
    return this.encrypt(JSON.stringify(v));
  }

  decryptJson<T>(v: string): T {
    return JSON.parse(this.decrypt(v)) as T;
  }

  /** Deterministic keyed hash so identifiers can be matched without storing them in clear. */
  index(value: string): string {
    return createHmac('sha256', this.key('index')).update(value.trim().toLowerCase()).digest('hex');
  }
}

/**
 * RSA encryption of sensitive request fields with ABDM's public certificate. The padding comes from the
 * certificate response; an algorithm we do not recognise is refused rather than guessed.
 */
export function rsaEncryptForAbdm(plain: string, publicKeyBase64: string, algorithm: string): string {
  const m = /^RSA\/ECB\/OAEPWithSHA-(1|256)AndMGF1Padding$/i.exec(algorithm);
  if (!m) throw new Error(`Unsupported ABDM encryption algorithm: ${algorithm}`);
  const der = Buffer.from(publicKeyBase64.replace(/-----[^-]+-----|\s/g, ''), 'base64');
  const key = createPublicKey({ key: der, format: 'der', type: 'spki' });
  return publicEncrypt({ key, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: `sha${m[1]}` }, Buffer.from(plain, 'utf8')).toString('base64');
}
