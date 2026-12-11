import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

/**
 * ABDM health-record encryption, compatible with Fidelius (the NHA reference tool, Java + BouncyCastle):
 *
 *   - ECDH on "curve25519" as BouncyCastle's CustomNamedCurves defines it: Curve25519 written in short Weierstrass
 *     form (y^2 = x^3 + ax + b over p = 2^255 - 19). This is NOT RFC 7748 X25519, so Node's built-in X25519
 *     cannot be used; the arithmetic is here.
 *   - Public keys: uncompressed point 04 || X || Y (65 bytes, base64), or the X.509 SubjectPublicKeyInfo form.
 *   - Private key: base64 of the big-endian scalar (a signed BigInteger.toByteArray(), so a leading 00 may appear).
 *   - Shared secret: the x coordinate of d*Q, 32 bytes.
 *   - Session key: HKDF-SHA256, salt = first 20 bytes of (nonceA XOR nonceB), empty info, 32 bytes.
 *   - IV: last 12 bytes of the same XOR. AES-256-GCM, no additional data, 16-byte tag appended, base64.
 *
 * Verified against the worked example in the Fidelius README (see fidelius.spec.ts). Scalar multiplication is
 * not constant time; keys here are used once per transfer and never reused.
 */

// Curve parameters, read from the X.509 key in the Fidelius README.
const P = 0x7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffedn;
const A = 0x2aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa984914a144n;
const B = 0x7b425ed097b425ed097b425ed097b425ed097b425ed097b4260b5e9c7710c864n;
const GX = 0x2aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaad245an;
const GY = 0x20ae19a1b8a086b4e01edd2c7748d14c923d4d7e6d7c61b229e9c5a27eced3d9n;
const N = 0x1000000000000000000000000000000014def9dea2f79cd65812631a5cf5d3edn;

type Point = { x: bigint; y: bigint } | null; // null is the point at infinity
const G: Point = { x: GX, y: GY };

const mod = (a: bigint, m = P) => ((a % m) + m) % m;
function inv(a: bigint, m = P): bigint {
  let [lo, hi, x0, x1] = [mod(a, m), m, 1n, 0n];
  while (hi) {
    const q = lo / hi;
    [lo, hi, x0, x1] = [hi, lo - q * hi, x1, x0 - q * x1];
  }
  return mod(x0, m);
}

const onCurve = (p: Point) => !p || mod(p.y * p.y) === mod(p.x * p.x * p.x + A * p.x + B);

function add(p: Point, q: Point): Point {
  if (!p) return q;
  if (!q) return p;
  if (p.x === q.x) {
    if (mod(p.y + q.y) === 0n) return null;
    const l = mod((3n * p.x * p.x + A) * inv(2n * p.y));
    const x = mod(l * l - 2n * p.x);
    return { x, y: mod(l * (p.x - x) - p.y) };
  }
  const l = mod((q.y - p.y) * inv(q.x - p.x));
  const x = mod(l * l - p.x - q.x);
  return { x, y: mod(l * (p.x - x) - p.y) };
}

function mul(k: bigint, p: Point): Point {
  let result: Point = null;
  let addend = p;
  for (let e = k; e > 0n; e >>= 1n) {
    if (e & 1n) result = add(result, addend);
    addend = add(addend, addend);
  }
  return result;
}

const toBig = (b: Buffer) => BigInt(`0x${b.toString('hex') || '0'}`);
const toBytes = (n: bigint, len: number) => Buffer.from(n.toString(16).padStart(len * 2, '0'), 'hex');

export interface KeyMaterial {
  /** base64 of the big-endian private scalar (32 bytes). Never leaves this server. */
  privateKey: string;
  /** base64 of the uncompressed public point (65 bytes). Used for the key agreement itself. */
  publicKey: string;
  /** base64 X.509 SubjectPublicKeyInfo of the same key: the form ABDM's keyValue field is documented to carry. */
  publicKeySpki: string;
  /** base64, 32 random bytes. */
  nonce: string;
}

export function generateKeyMaterial(rng: (n: number) => Buffer = randomBytes): KeyMaterial {
  let d = 0n;
  do d = toBig(rng(32)) % N; while (d === 0n);
  const q = mul(d, G)!;
  const publicKey = encodePoint(q);
  return { privateKey: toBytes(d, 32).toString('base64'), publicKey, publicKeySpki: encodeSpki(publicKey), nonce: rng(32).toString('base64') };
}

/**
 * The fixed start of an X.509 SubjectPublicKeyInfo for Fidelius's curve: the explicit curve parameters, then the
 * BIT STRING header (03 42 00) that precedes the 65-byte point. Taken from the key in the Fidelius README, which the
 * Java reference tool produced, and checked byte for byte against it in fidelius.spec.ts.
 */
const SPKI_HEADER = Buffer.from(
  'MIIBMTCB6gYHKoZIzj0CATCB3gIBATArBgcqhkjOPQEBAiB/////////////////////////////////////////7TBEBCAqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqYSRShRAQge0Je0Je0Je0Je0Je0Je0Je0Je0Je0Je0JgtenHcQyGQEQQQqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq0kWiCuGaG4oIa04B7dLHdI0UySPU1+bXxhsinpxaJ+ztPZAiAQAAAAAAAAAAAAAAAAAAAAFN753qL3nNZYEmMaXPXT7QIBCANCAA==',
  'base64',
);

/** Wraps a public key given as an uncompressed point (or already as X.509) into X.509 SubjectPublicKeyInfo, base64. */
export function encodeSpki(publicKey: string): string {
  const q = decodePublicKey(publicKey); // refuses anything that is not a valid point of the large subgroup
  return Buffer.concat([SPKI_HEADER, Buffer.from([4]), toBytes(q.x, 32), toBytes(q.y, 32)]).toString('base64');
}

const encodePoint = (q: NonNullable<Point>) => Buffer.concat([Buffer.from([4]), toBytes(q.x, 32), toBytes(q.y, 32)]).toString('base64');

/** Reads a public key given as an uncompressed point or as X.509 SubjectPublicKeyInfo (as Fidelius accepts both). */
export function decodePublicKey(base64: string): NonNullable<Point> {
  const raw = Buffer.from(base64, 'base64');
  // In an SPKI the point is the last 65 bytes (the BIT STRING content); anything else is not a key we accept.
  const point = raw.length === 65 ? raw : raw.length > 65 && raw.at(-65) === 4 && raw.at(-66) === 0 ? raw.subarray(-65) : null;
  if (!point || point[0] !== 4) throw new Error('InvalidPublicKey');
  const q: Point = { x: toBig(point.subarray(1, 33)), y: toBig(point.subarray(33, 65)) };
  // Refuse anything that is not a proper point of the large subgroup: this stops invalid-curve and small-subgroup attacks.
  if (q.x >= P || q.y >= P || !onCurve(q) || mul(N, q) !== null) throw new Error('InvalidPublicKey');
  return q;
}

/** x coordinate of d*Q, 32 bytes. */
export function sharedSecret(privateKey: string, peerPublicKey: string): Buffer {
  // Fidelius reads the private key as a signed BigInteger; a negative or zero value is never one of ours.
  const bytes = Buffer.from(privateKey, 'base64');
  const d = toBig(bytes);
  if (bytes.length === 0 || bytes[0]! & 0x80 || d === 0n || d >= N) throw new Error('InvalidPrivateKey');
  const s = mul(d, decodePublicKey(peerPublicKey));
  if (!s) throw new Error('InvalidPublicKey');
  return toBytes(s.x, 32);
}

function sessionKeyAndIv(privateKey: string, peerPublicKey: string, nonceA: string, nonceB: string) {
  const a = Buffer.from(nonceA, 'base64');
  const b = Buffer.from(nonceB, 'base64');
  if (a.length !== 32 || b.length !== 32) throw new Error('InvalidNonce');
  const xor = Buffer.from(a.map((v, i) => v ^ b[i]!));
  const key = Buffer.from(hkdfSync('sha256', sharedSecret(privateKey, peerPublicKey), xor.subarray(0, 20), Buffer.alloc(0), 32));
  return { key, iv: xor.subarray(20) };
}

/** Encrypts for the other side. Output: base64(ciphertext || 16-byte tag). */
export function encrypt(plain: string | Buffer, own: { privateKey: string; nonce: string }, peer: { publicKey: string; nonce: string }): string {
  const { key, iv } = sessionKeyAndIv(own.privateKey, peer.publicKey, own.nonce, peer.nonce);
  const c = createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([data, c.getAuthTag()]).toString('base64');
}

export function decrypt(encrypted: string, own: { privateKey: string; nonce: string }, peer: { publicKey: string; nonce: string }): Buffer {
  const { key, iv } = sessionKeyAndIv(own.privateKey, peer.publicKey, own.nonce, peer.nonce);
  const raw = Buffer.from(encrypted, 'base64');
  if (raw.length < 16) throw new Error('InvalidCiphertext');
  const d = createDecipheriv('aes-256-gcm', key, iv);
  d.setAuthTag(raw.subarray(-16));
  return Buffer.concat([d.update(raw.subarray(0, -16)), d.final()]);
}
