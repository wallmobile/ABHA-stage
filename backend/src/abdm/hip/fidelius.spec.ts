import { decodePublicKey, decrypt, encodeSpki, encrypt, generateKeyMaterial, sharedSecret } from './fidelius';

// Worked example from the Fidelius CLI README (github.com/mgrmtech/fidelius-cli), produced by the Java reference tool.
const requester = {
  privateKey: 'DMxHPri8d7IT23KgLk281zZenMfVHSdeamq0RhwlIBk=',
  publicKey: 'BAheD5rUqTy4V5xR4/6HWmYpopu5CO+KO8BECS0udNqUTSNo91TIqIIy1A4Vh+F94c+n9vAcwXU2bGcfsI5f69Y=',
  nonce: '6uj1RdDUbcpI3lVMZvijkMC8Te20O4Bcyz0SyivX8Eg=',
};
const sender = {
  privateKey: 'AYhVZpbVeX4KS5Qm/W0+9Ye2q3rnVVGmqRICmseWni4=',
  publicKey: 'BABVt+mpRLMXiQpIfEq6bj8hlXsdtXIxLsspmMgLNI1SR5mHgDVbjHO2A+U4QlMddGzqyEidzm1AkhtSxSO2Ahg=',
  nonce: 'lmXgblZwotx+DfBgKJF0lZXtAXgBEYr5khh79Zytr2Y=',
};
const PLAIN = "Wormtail should never have been Potter cottage's secret keeper.";
const FIDELIUS_OUTPUT = 'pzMvVZNNVtJzqPkkxcCbBUWgDEBy/mBXIeT2dJWI16ZAQnnXUb9lI+S4k8XK6mgZSKKSRIHkcNvJpllnBg548wUgavBa0vCRRwdL6kY6Yw==';
const REQUESTER_X509 = 'MIIBMTCB6gYHKoZIzj0CATCB3gIBATArBgcqhkjOPQEBAiB/////////////////////////////////////////7TBEBCAqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqYSRShRAQge0Je0Je0Je0Je0Je0Je0Je0Je0Je0Je0JgtenHcQyGQEQQQqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq0kWiCuGaG4oIa04B7dLHdI0UySPU1+bXxhsinpxaJ+ztPZAiAQAAAAAAAAAAAAAAAAAAAAFN753qL3nNZYEmMaXPXT7QIBCANCAAQIXg+a1Kk8uFecUeP+h1pmKaKbuQjvijvARAktLnTalE0jaPdUyKiCMtQOFYfhfeHPp/bwHMF1NmxnH7COX+vW';

describe('ABDM record encryption (Fidelius-compatible)', () => {
  it('produces exactly the ciphertext of the Java reference tool for its worked example', () => {
    expect(encrypt(PLAIN, sender, requester)).toBe(FIDELIUS_OUTPUT);
  });

  it('decrypts the reference tool\'s ciphertext with the requester\'s key', () => {
    expect(decrypt(FIDELIUS_OUTPUT, requester, sender).toString()).toBe(PLAIN);
  });

  it('reads a requester key given in X.509 form, as Fidelius does', () => {
    expect(encrypt(PLAIN, sender, { ...requester, publicKey: REQUESTER_X509 })).toBe(FIDELIUS_OUTPUT);
  });

  it('wraps the README requester key into exactly the X.509 form the Java tool produced', () => {
    expect(encodeSpki(requester.publicKey)).toBe(REQUESTER_X509);
    expect(encodeSpki(REQUESTER_X509)).toBe(REQUESTER_X509); // already X.509: unchanged
  });

  it('generates key material whose X.509 form is the same key as the raw point', () => {
    const k = generateKeyMaterial();
    const spki = Buffer.from(k.publicKeySpki, 'base64');
    expect(spki).toHaveLength(309);
    expect(spki.subarray(-65).equals(Buffer.from(k.publicKey, 'base64'))).toBe(true);
    expect(spki.subarray(0, 244).equals(Buffer.from(REQUESTER_X509, 'base64').subarray(0, 244))).toBe(true);
    expect(decodePublicKey(k.publicKeySpki)).toEqual(decodePublicKey(k.publicKey));
  });

  it('encrypts and decrypts the same whichever form of the peer key is given (raw points stay readable)', () => {
    const hiu = generateKeyMaterial();
    const hip = generateKeyMaterial();
    const viaSpki = encrypt(PLAIN, hip, { publicKey: hiu.publicKeySpki, nonce: hiu.nonce });
    const viaRaw = encrypt(PLAIN, hip, { publicKey: hiu.publicKey, nonce: hiu.nonce });
    expect(viaSpki).toBe(viaRaw);
    expect(decrypt(viaSpki, hiu, { publicKey: hip.publicKeySpki, nonce: hip.nonce }).toString()).toBe(PLAIN);
    expect(decrypt(viaSpki, hiu, { publicKey: hip.publicKey, nonce: hip.nonce }).toString()).toBe(PLAIN);
  });

  it('reads the example key printed in ABDM\'s own documentation (a raw point, though the schema text says X.509), and its X.509 wrapping', () => {
    const docsExample = 'BFN7KTdOT0jIAExG2A8Jg+01wMPWxptiGqwHRVvtiVEsUq2FR7P2UdqZxJyPJSeR6muai21iQhasNxnhh8I5M+g=';
    expect(Buffer.from(docsExample, 'base64')).toHaveLength(65);
    const q = decodePublicKey(docsExample);
    expect(decodePublicKey(encodeSpki(docsExample))).toEqual(q);
  });

  it('refuses to wrap a key that is not a valid point', () => {
    const bad = Buffer.from(requester.publicKey, 'base64');
    bad[64] = bad[64]! ^ 1;
    expect(() => encodeSpki(bad.toString('base64'))).toThrow('InvalidPublicKey');
  });

  it('agrees on the shared secret from either side', () => {
    expect(sharedSecret(sender.privateKey, requester.publicKey).equals(sharedSecret(requester.privateKey, sender.publicKey))).toBe(true);
  });

  it('round-trips fresh key material and large, non-ASCII records', () => {
    const hiu = generateKeyMaterial();
    const hip = generateKeyMaterial();
    expect(Buffer.from(hip.publicKey, 'base64')).toHaveLength(65);
    expect(Buffer.from(hip.publicKey, 'base64')[0]).toBe(4);
    const bundle = JSON.stringify({ resourceType: 'Bundle', note: 'रोगी का नाम: आशा — ' + 'x'.repeat(200_000) });
    const sealed = encrypt(bundle, hip, hiu);
    expect(decrypt(sealed, hiu, hip).toString()).toBe(bundle);
  });

  it('fails closed: a changed byte, the wrong key or wrong nonce all fail authentication', () => {
    const sealed = Buffer.from(encrypt(PLAIN, sender, requester), 'base64');
    sealed[3] = sealed[3]! ^ 1;
    expect(() => decrypt(sealed.toString('base64'), requester, sender)).toThrow();
    expect(() => decrypt(FIDELIUS_OUTPUT, generateKeyMaterial(), sender)).toThrow();
    expect(() => decrypt(FIDELIUS_OUTPUT, requester, { ...sender, nonce: generateKeyMaterial().nonce })).toThrow();
  });

  it('refuses public keys that are not on the curve or not in the large subgroup', () => {
    const bad = Buffer.from(requester.publicKey, 'base64');
    bad[64] = bad[64]! ^ 1; // off the curve
    expect(() => decodePublicKey(bad.toString('base64'))).toThrow('InvalidPublicKey');
    expect(() => decodePublicKey(Buffer.concat([Buffer.from([4]), Buffer.alloc(64)]).toString('base64'))).toThrow('InvalidPublicKey'); // (0,0)
    expect(() => decodePublicKey(Buffer.alloc(33, 2).toString('base64'))).toThrow('InvalidPublicKey'); // compressed form not accepted
    expect(() => sharedSecret('AA==', requester.publicKey)).toThrow('InvalidPrivateKey');
  });
});
