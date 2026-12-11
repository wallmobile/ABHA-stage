import { spawnSync } from 'node:child_process';
import { decrypt, encodeSpki, encrypt, generateKeyMaterial } from './fidelius';

// Cross-check against the Java reference tool (Fidelius CLI). Skipped unless `npm run fidelius:crosscheck` has built it
// and set FIDELIUS_JAVA (the java program) and FIDELIUS_CLASSPATH (its classes and BouncyCastle).
const java = process.env.FIDELIUS_JAVA;
const classpath = process.env.FIDELIUS_CLASSPATH;
const run = (java && classpath ? describe : describe.skip);

const fidelius = (...args: string[]) => {
  const r = spawnSync(java!, ['-Dfile.encoding=UTF-8', '-cp', classpath!, 'com.mgrm.fidelius.Main', ...args], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`Fidelius CLI failed: ${r.stderr.slice(0, 400)}`);
  return r.stdout.trim().split(/\r?\n/);
};
const javaKeys = () => {
  const [privateKey, publicKey, x509PublicKey, nonce] = fidelius('gkm');
  return { privateKey: privateKey!, publicKey: publicKey!, x509PublicKey: x509PublicKey!, nonce: nonce! };
};
const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');
const fromB64 = (s: string) => Buffer.from(s, 'base64').toString('utf8');

const PAYLOADS: Record<string, string> = {
  ascii: "Wormtail should never have been Potter cottage's secret keeper.",
  unicode: 'मरीज़: आशा वर्मा · दवा: पैरासिटामोल 500 mg · ₹500 · ✓ 🙂',
  fhir: JSON.stringify({ resourceType: 'Bundle', type: 'document', entry: Array.from({ length: 40 }, (_, i) => ({ resource: { resourceType: 'Observation', id: `o-${i}`, valueString: `Reading ${i} — नमस्ते` } })) }),
};

run('Fidelius-compatible encryption against the Java reference tool', () => {
  jest.setTimeout(120_000);

  it.each(Object.keys(PAYLOADS))('we encrypt, the Java tool decrypts (%s), with the key given raw and as X.509', (name) => {
    for (let round = 0; round < 2; round++) {
      const hiu = javaKeys();
      const hip = generateKeyMaterial();
      for (const requesterKey of [hiu.publicKey, hiu.x509PublicKey]) {
        const encrypted = encrypt(PAYLOADS[name]!, hip, { publicKey: requesterKey, nonce: hiu.nonce });
        const [plainB64] = fidelius('dec', encrypted, hip.nonce, hiu.nonce, hiu.privateKey, hip.publicKey);
        expect(fromB64(plainB64!)).toBe(PAYLOADS[name]);
      }
    }
  });

  it.each(Object.keys(PAYLOADS))('the Java tool encrypts, we decrypt (%s)', (name) => {
    for (let round = 0; round < 2; round++) {
      const hip = javaKeys();
      const hiu = generateKeyMaterial();
      const [encrypted] = fidelius('enc', b64(PAYLOADS[name]!), hip.nonce, hiu.nonce, hip.privateKey, hiu.publicKey);
      expect(decrypt(encrypted!, hiu, { publicKey: hip.publicKey, nonce: hip.nonce }).toString('utf8')).toBe(PAYLOADS[name]);
    }
  });

  it('our X.509 encoding of a key is byte-identical to the Java tool\'s own (so ABDM-side readers get what they expect)', () => {
    for (let round = 0; round < 3; round++) {
      const k = javaKeys();
      expect(encodeSpki(k.publicKey)).toBe(k.x509PublicKey);
    }
  });

  it('the Java tool decrypts a page encrypted for it using a key it gave in X.509 form, and decrypts with our X.509 key as sender key', () => {
    const hiu = javaKeys();
    const hip = generateKeyMaterial();
    const encrypted = encrypt(PAYLOADS.fhir!, hip, { publicKey: hiu.x509PublicKey, nonce: hiu.nonce });
    const [plainB64] = fidelius('dec', encrypted, hip.nonce, hiu.nonce, hiu.privateKey, hip.publicKeySpki);
    expect(fromB64(plainB64!)).toBe(PAYLOADS.fhir);
  });

  it('agrees on the ciphertext itself for the same keys and nonces (deterministic given the inputs)', () => {
    const hip = javaKeys();
    const hiu = generateKeyMaterial();
    const [theirs] = fidelius('enc', b64(PAYLOADS.ascii!), hip.nonce, hiu.nonce, hip.privateKey, hiu.publicKey);
    const ours = encrypt(PAYLOADS.ascii!, { privateKey: hip.privateKey, nonce: hip.nonce }, { publicKey: hiu.publicKey, nonce: hiu.nonce });
    expect(ours).toBe(theirs);
  });

  it('the Java tool refuses what we refuse: a tampered ciphertext', () => {
    const hiu = javaKeys();
    const hip = generateKeyMaterial();
    const encrypted = Buffer.from(encrypt(PAYLOADS.ascii!, hip, { publicKey: hiu.publicKey, nonce: hiu.nonce }), 'base64');
    encrypted[3] = encrypted[3]! ^ 1;
    const [plainB64] = fidelius('dec', encrypted.toString('base64'), hip.nonce, hiu.nonce, hiu.privateKey, hip.publicKey);
    expect(fromB64(plainB64 ?? '')).not.toBe(PAYLOADS.ascii);
  });
});
