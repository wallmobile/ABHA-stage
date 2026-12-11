import { createHash } from 'node:crypto';
import { encrypt, generateKeyMaterial } from '../hip/fidelius';
import { canMove, checkConsentRequest, consentInitBody, hiTypeOf, readArtefact, readEntry, transferAllowed } from './hiu-rules';

const now = new Date('2030-05-15T02:00:00.000Z');
const ok = { purposeCode: 'CAREMGT', hiTypes: ['OPConsultation'], accessMode: 'VIEW', rangeFrom: new Date('2030-05-01T00:00:00Z'), rangeTo: new Date('2030-05-15T00:00:00Z'), dataEraseAt: new Date('2030-06-30T00:00:00Z') };

describe('M3 rules: what may be asked', () => {
  it('accepts a complete request', () => expect(checkConsentRequest(ok, now)).toMatchObject({ ok: true }));
  it.each([
    [{ purposeCode: 'X' }, /purpose/], [{ hiTypes: [] }, /at least one/], [{ hiTypes: ['Nope'] }, /Unknown record type/], [{ hiTypes: ['Invoice', 'Invoice'] }, /twice/],
    [{ accessMode: 'COPY' }, /access mode/], [{ rangeFrom: new Date('2030-05-16T00:00:00Z') }, /start date is after/], [{ rangeTo: new Date('2031-01-01T00:00:00Z') }, /future/],
    [{ dataEraseAt: new Date('2030-05-14T00:00:00Z') }, /must be in the future/], [{ rangeFrom: new Date('x') }, /not valid/],
  ])('refuses %j', (over, why) => {
    const r = checkConsentRequest({ ...ok, ...over }, now);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.reason).toMatch(why);
  });
  it('builds the init body with UTC dates, the purpose text and no hip unless chosen', () => {
    const b = consentInitBody({ ...ok, abhaAddress: 'a@sbx', hiuId: 'H1', hiuName: 'Hosp', requesterName: 'Dr A', requesterId: 'u1' });
    expect(b.consent).toMatchObject({ purpose: { code: 'CAREMGT', text: 'Care Management' }, patient: { id: 'a@sbx' }, hiu: { id: 'H1', name: 'Hosp' }, permission: { dateRange: { from: '2030-05-01T00:00:00.000Z' } } });
    expect(b.consent).not.toHaveProperty('hip');
    expect(consentInitBody({ ...ok, hipId: 'HIP1', abhaAddress: 'a@sbx', hiuId: 'H1', hiuName: 'Hosp', requesterName: 'x', requesterId: 'y' }).consent.hip).toEqual({ id: 'HIP1' });
  });
});

describe('M3 rules: status changes only move forward', () => {
  it.each([['SENT', 'REQUESTED', true], ['REQUESTED', 'GRANTED', true], ['GRANTED', 'REVOKED', true], ['GRANTED', 'EXPIRED', true], ['GRANTED', 'DENIED', false], ['DENIED', 'GRANTED', false], ['REVOKED', 'GRANTED', false], ['EXPIRED', 'GRANTED', false], ['FAILED', 'GRANTED', false], ['GRANTED', 'GRANTED', false], ['REQUESTED', 'SENT', false]] as const)(
    '%s -> %s: %s', (from, to, allowed) => expect(canMove(from, to)).toBe(allowed),
  );
});

describe('M3 rules: the artefact must be the one we asked for', () => {
  const expected = { artefactId: 'c1', hiuId: 'H1', abhaAddress: 'A@sbx', hiTypes: ['OPConsultation', 'Prescription'] };
  const consent = (d: object = {}, status = 'GRANTED') => ({
    status, consentDetail: { consentId: 'c1', hiu: { id: 'H1' }, patient: { id: 'a@sbx' }, hiTypes: ['OPConsultation'], hip: { id: 'P', name: 'N' }, permission: { dateRange: { from: '2030-05-01T00:00:00Z', to: '2030-05-15T00:00:00Z' }, dataEraseAt: '2030-06-30T00:00:00Z' }, ...d },
  });
  it('reads a matching artefact (the address is compared without regard to case)', () => expect(readArtefact(consent(), expected)).toMatchObject({ ok: true, value: { status: 'GRANTED', hipId: 'P' } }));
  it.each([[{ consentId: 'other' }], [{ hiu: { id: 'X' } }], [{ patient: { id: 'b@sbx' } }], [{ hiTypes: ['Invoice'] }], [{ permission: {} }]])('refuses %j', (over) => expect(readArtefact(consent(over), expected).ok).toBe(false));
  it('refuses an unknown status or a missing detail', () => {
    expect(readArtefact(consent({}, 'MAYBE'), expected).ok).toBe(false);
    expect(readArtefact({ status: 'GRANTED' }, expected).ok).toBe(false);
  });
  it('allows a transfer only while granted, unexpired and inside the agreed range', () => {
    const a = { status: 'GRANTED', rangeFrom: new Date('2030-05-01T00:00:00Z'), rangeTo: new Date('2030-05-15T00:00:00Z'), expiresAt: new Date('2030-06-30T00:00:00Z') };
    const req = { from: new Date('2030-05-02T00:00:00Z'), to: new Date('2030-05-10T00:00:00Z') };
    expect(transferAllowed(a, req, now)).toBeNull();
    expect(transferAllowed({ ...a, status: 'REVOKED' }, req, now)).toMatch(/revoked/);
    expect(transferAllowed({ ...a, status: 'EXPIRED' }, req, now)).toMatch(/expired/);
    expect(transferAllowed({ ...a, expiresAt: new Date('2030-05-15T01:00:00Z') }, req, now)).toMatch(/expired/);
    expect(transferAllowed({ ...a, status: 'NOTIFIED' }, req, now)).toMatch(/not granted/);
    expect(transferAllowed(a, { from: new Date('2030-04-01T00:00:00Z'), to: req.to }, now)).toMatch(/outside/);
    expect(transferAllowed(a, { from: req.to, to: req.from }, now)).toMatch(/after/);
  });
});

describe('M3 rules: reading a pushed record', () => {
  const hiu = generateKeyMaterial();
  const hip = generateKeyMaterial();
  const content = JSON.stringify({ resourceType: 'Bundle', entry: [{ resource: { resourceType: 'Composition', type: { coding: [{ code: '371530004' }] } } }] });
  const entry = (over: object = {}, text = content) => ({
    content: encrypt(text, hip, { publicKey: hiu.publicKey, nonce: hiu.nonce }), checksum: createHash('md5').update(text).digest('hex'), careContextReference: 'CC1', media: 'application/fhir+json', ...over,
  });
  const read = (e: any) => readEntry(e, hiu, { publicKey: hip.publicKey, nonce: hip.nonce });
  it('decrypts, checks the checksum and the bundle', () => expect(read(entry())).toMatchObject({ ok: true, content, careContextReference: 'CC1' }));
  it('refuses a wrong checksum, bad ciphertext, non-JSON, a non-bundle and a missing care context', () => {
    expect(read(entry({ checksum: 'abc' }))).toMatchObject({ ok: false, reason: expect.stringMatching(/checksum/) });
    expect(read(entry({ content: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' }))).toMatchObject({ ok: false, reason: expect.stringMatching(/decrypted/) });
    expect(read(entry({}, 'not json'))).toMatchObject({ ok: false, reason: expect.stringMatching(/JSON/) });
    expect(read(entry({}, '{"resourceType":"Patient"}'))).toMatchObject({ ok: false, reason: expect.stringMatching(/bundle/) });
    expect(read(entry({ careContextReference: '' })).ok).toBe(false);
  });
  it('tells the HI type from the Composition code', () => {
    expect(hiTypeOf(content)).toBe('OPConsultation');
    expect(hiTypeOf('{}')).toBeNull();
    expect(hiTypeOf('nope')).toBeNull();
  });
});
