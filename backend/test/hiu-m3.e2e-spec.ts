import { randomUUID } from 'node:crypto';
import { ABDM_MOCK, type MockAbdm } from '../src/abdm/client/mock-transport';
import { FieldCrypto } from '../src/abdm/crypto';
import { decodePublicKey } from '../src/abdm/hip/fidelius';
import { STRONG_PW, SUPER, TestCtx, bearer, bootstrap, tokensFor } from './helpers';

// Clock frozen at 2030-05-15. The simulator plays ABDM, the patient's consent manager and the HIP.
const HIU = 'IN2910000088';
const FROM = '2030-05-01T00:00:00.000Z';
const TO = '2030-05-15T00:00:00.000Z';
const ERASE = '2030-06-30T00:00:00.000Z';

describe('M3 (HIU): consent request and record retrieval (e2e, simulator)', () => {
  let ctx: TestCtx;
  let mock: MockAbdm;
  let crypto: FieldCrypto;
  let admin: string;
  let f1: string;
  const tok: Record<string, string> = {};
  let phone = 9840000000;

  const call = (method: 'get' | 'post' | 'put', path: string, token: string, body?: object) => {
    const r = ctx.http()[method](path).set(bearer(token));
    return body === undefined ? r : r.send(body);
  };
  async function staff(key: string, role: string) {
    const email = `${key}@hiu-hospital.test`;
    const r = await call('post', '/api/v1/users', admin, { email, fullName: `Staff ${key}`, password: STRONG_PW, role, facilityIds: [f1] });
    expect(r.status).toBe(201);
    tok[key] = (await tokensFor(ctx, email, STRONG_PW, 'hiu-hospital')).accessToken;
  }
  /** A patient with a verified ABHA address; the address decides what the simulated patient does ("deny...", "two..."). */
  async function patient(address: string) {
    const p = await call('post', '/api/v1/patients', tok.rec, { fullName: `Hiu Patient ${phone}`, dateOfBirth: '1984-04-04', gender: 'FEMALE', phone: `+91${phone++}`, facilityId: f1 });
    expect(p.status).toBe(201);
    const row = await ctx.prisma.patient.findUniqueOrThrow({ where: { id: p.body.id }, select: { tenantId: true } });
    await ctx.prisma.patientAbhaAddress.create({
      data: { tenantId: row.tenantId, patientId: p.body.id, addressEnc: crypto.encrypt(address), addressHash: crypto.index(address), verified: true, environment: 'mock' },
    });
    return p.body.id as string;
  }
  const ask = (patientId: string, over: Record<string, unknown> = {}, token = tok.doc!) =>
    call('post', '/api/v1/abdm/hiu/consent-requests', token, {
      facilityId: f1, patientId, purposeCode: 'CAREMGT', hiTypes: ['OPConsultation', 'Prescription'], accessMode: 'VIEW', rangeFrom: FROM, rangeTo: TO, dataEraseAt: ERASE, ...over,
    });
  const initCalls = () => mock.calls.filter((c) => c.url.endsWith('/consent/v3/request/init'));
  const notifies = () => mock.calls.filter((c) => c.url.endsWith('/data-flow/v3/health-information/notify') && c.body?.notification?.notifier?.type === 'HIU');

  beforeAll(async () => {
    ctx = await bootstrap();
    mock = ctx.app.get(ABDM_MOCK);
    crypto = ctx.app.get(FieldCrypto);
    const superToken = (await tokensFor(ctx, SUPER.email, SUPER.password)).accessToken;
    await call('post', '/api/v1/tenants', superToken, { name: 'hiu-hospital', code: 'hiu-hospital', admin: { email: 'admin@hiu-hospital.test', fullName: 'Admin', password: STRONG_PW } }).expect(201);
    admin = (await tokensFor(ctx, 'admin@hiu-hospital.test', STRONG_PW, 'hiu-hospital')).accessToken;
    f1 = (await call('post', '/api/v1/facilities', admin, { name: 'Hiu Main', code: 'MAIN' })).body.id;
    await call('put', `/api/v1/abdm/facilities/${f1}`, superToken, { hipId: HIU }).expect(200);
    for (const [k, r] of [['doc', 'DOCTOR'], ['rec', 'RECEPTIONIST'], ['nurse', 'NURSE']] as const) await staff(k, r);
  });

  beforeEach(() => mock.setCorruptChecksum(false));
  afterAll(async () => ctx.app.close());

  it('HIU_FLOW_102/104: sends the request, is given an id, the patient grants, and the artefact is fetched and stored', async () => {
    const p = await patient('hiu.patient1@sbx');
    const res = await ask(p).expect(201);
    expect(res.body).toMatchObject({ status: 'GRANTED', consentRequestId: expect.any(String), hiTypes: ['OPConsultation', 'Prescription'] });
    expect(res.body.artefacts).toHaveLength(1);
    expect(res.body.artefacts[0]).toMatchObject({ status: 'GRANTED', hipId: 'MOCK-HIP-1', signature: 'UNVERIFIED' });

    // What ABDM was sent: purpose, the patient's address, us as the HIU, UTC dates with milliseconds.
    const sent = initCalls().at(-1)!;
    expect(sent.headers['X-CM-ID']).toBe('sbx');
    expect(sent.body.consent).toMatchObject({
      purpose: { code: 'CAREMGT', text: 'Care Management' }, patient: { id: 'hiu.patient1@sbx' }, hiu: { id: HIU }, hiTypes: ['OPConsultation', 'Prescription'],
      permission: { accessMode: 'VIEW', dateRange: { from: FROM, to: TO }, dataEraseAt: ERASE },
    });
    // The patient's address and the artefact detail are stored encrypted.
    const stored = await ctx.prisma.hiuConsentArtefact.findFirstOrThrow({ where: { requestRowId: res.body.id } });
    expect(stored.detailEnc).not.toContain('hiu.patient1');
    expect((await ctx.prisma.hiuConsentRequest.findUniqueOrThrow({ where: { id: res.body.id } })).abhaAddressEnc).not.toContain('hiu.patient1');
    // ABDM was told the notice was received, one entry per artefact.
    const ack = mock.calls.filter((c) => c.url.endsWith('/consent/v3/request/hiu/on-notify')).at(-1)!;
    expect(ack.body.acknowledgement).toEqual([{ status: 'OK', consentId: stored.artefactId }]);
    expect(ack.body.response.requestId).toEqual(expect.any(String));
  });

  it('HIU_FLOW_105/301: a denied or expired request ends there and no artefact exists', async () => {
    for (const [address, status] of [['deny.me@sbx', 'DENIED'], ['expire.me@sbx', 'EXPIRED']] as const) {
      const p = await patient(address);
      const res = await ask(p).expect(201);
      expect(res.body).toMatchObject({ status, artefacts: [] });
    }
  });

  it('keeps a request REQUESTED while the patient has not decided, and asks ABDM for its status on demand', async () => {
    const p = await patient('pending.me@sbx');
    const res = await ask(p).expect(201);
    expect(res.body.status).toBe('REQUESTED');
    const again = await call('post', `/api/v1/abdm/hiu/consent-requests/${res.body.id}/refresh`, tok.doc).expect(200);
    expect(again.body.status).toBe('REQUESTED');
    expect(mock.calls.filter((c) => c.url.endsWith('/consent/v3/request/status')).at(-1)!.headers['X-HIU-ID']).toBe(HIU);
  });

  it('one request can produce two artefacts (two HIPs) and each is fetched on its own', async () => {
    const p = await patient('two.hips@sbx');
    const res = await ask(p).expect(201);
    expect(res.body.artefacts.map((a: any) => [a.status, a.hipId]).sort()).toEqual([['GRANTED', 'MOCK-HIP-1'], ['GRANTED', 'MOCK-HIP-2']]);
  });

  it('HIU_FLOW_106: retrieves the records: decrypted, checksummed, stored encrypted, and ABDM is told they were received', async () => {
    const p = await patient('hiu.patient2@sbx');
    const consent = (await ask(p).expect(201)).body;
    const artefact = consent.artefacts[0];
    const before = notifies().length;

    const req = (await call('post', `/api/v1/abdm/hiu/artefacts/${artefact.id}/request-data`, tok.doc, {}).expect(202)).body;
    expect(req).toMatchObject({ status: 'RECEIVED', pagesReceived: 2, pageCount: 2, transactionId: expect.any(String) });
    expect(req.records.map((r: any) => r.hiType).sort()).toEqual(['OPConsultation', 'Prescription']);
    expect(req.records.every((r: any) => r.checksumOk)).toBe(true);

    // The request carried a one-time key, a nonce and a push address with a secret in it.
    const sent = mock.calls.filter((c) => c.url.endsWith('/data-flow/v3/health-information/request')).at(-1)!;
    expect(sent.headers['X-HIU-ID']).toBe(HIU);
    expect(sent.body.hiRequest).toMatchObject({ consent: { id: expect.any(String) }, keyMaterial: { cryptoAlg: 'ECDH', curve: 'curve25519', nonce: expect.any(String) } });
    // keyValue is X.509 SubjectPublicKeyInfo, as ABDM's M3 page documents, not a bare point: 65-byte point after a 244-byte header.
    const keyValue = Buffer.from(sent.body.hiRequest.keyMaterial.dhPublicKey.keyValue, 'base64');
    expect(keyValue).toHaveLength(309);
    expect(keyValue.subarray(0, 4).toString('hex')).toBe('308201' + '31');
    expect(() => decodePublicKey(keyValue.toString('base64'))).not.toThrow();
    expect(sent.body.hiRequest.dataPushUrl).toMatch(/\/api\/v1\/hiu\/data-push\/[\w-]{20,}$/);
    // Our private key is dropped once the transfer ends.
    expect((await ctx.prisma.hiuDataRequest.findUniqueOrThrow({ where: { id: req.id } })).privateKeyEnc).toBeNull();

    // ABDM is told: received, one status per care context.
    expect(notifies()).toHaveLength(before + 1);
    expect(notifies().at(-1)!.body.notification).toMatchObject({
      transactionId: req.transactionId, notifier: { type: 'HIU', id: HIU }, statusNotification: { sessionStatus: 'RECEIVED', statusResponses: [{ careContextReference: 'MOCK-OPD-1', hiStatus: 'OK' }] },
    });

    // Reading a record shows the bundle, and every read is audited.
    const read = await call('get', `/api/v1/abdm/hiu/data-requests/${req.id}/records/${req.records[0].id}`, tok.doc).expect(200);
    expect(read.body.content).toMatchObject({ resourceType: 'Bundle' });
    const stored = await ctx.prisma.hiuRecord.findUniqueOrThrow({ where: { id: req.records[0].id } });
    expect(stored.contentEnc).not.toContain('Composition');
    expect(await ctx.prisma.auditLog.count({ where: { action: 'hiu.record.read', resourceId: stored.id } })).toBe(1);
  });

  it('HIU_FLOW_201/202: a revoked consent stops further requests', async () => {
    const p = await patient('hiu.patient3@sbx');
    const consent = (await ask(p).expect(201)).body;
    const artefact = consent.artefacts[0];
    const artefactId = (await ctx.prisma.hiuConsentArtefact.findUniqueOrThrow({ where: { id: artefact.id } })).artefactId;

    mock.endConsent(artefactId, 'REVOKED');
    await mock.settled();
    const after = (await call('get', `/api/v1/abdm/hiu/consent-requests/${consent.id}`, tok.doc).expect(200)).body;
    expect(after.status).toBe('REVOKED');
    expect(after.artefacts[0].status).toBe('REVOKED');
    const res = await call('post', `/api/v1/abdm/hiu/artefacts/${artefact.id}/request-data`, tok.doc, {}).expect(409);
    expect(res.body.message ?? JSON.stringify(res.body)).toMatch(/revoked/i);
  });

  it('refuses dates outside what the patient agreed to, before anything is sent', async () => {
    const p = await patient('hiu.patient4@sbx');
    const artefact = (await ask(p).expect(201)).body.artefacts[0];
    const calls = mock.calls.length;
    await call('post', `/api/v1/abdm/hiu/artefacts/${artefact.id}/request-data`, tok.doc, { from: '2030-04-01T00:00:00.000Z', to: TO }).expect(409);
    expect(mock.calls.length).toBe(calls);
  });

  it('a record whose checksum does not match ends the transfer, stores nothing and tells ABDM it failed', async () => {
    const p = await patient('hiu.patient5@sbx');
    const artefact = (await ask(p).expect(201)).body.artefacts[0];
    mock.setCorruptChecksum(true);
    const req = (await call('post', `/api/v1/abdm/hiu/artefacts/${artefact.id}/request-data`, tok.doc, {}).expect(202)).body;
    expect(req.status).toBe('FAILED');
    expect(req.reason).toMatch(/checksum/);
    expect(req.records).toEqual([]);
    expect(notifies().at(-1)!.body.notification.statusNotification).toMatchObject({ sessionStatus: 'FAILED', statusResponses: [{ hiStatus: 'ERRORED' }] });
  });

  it('validates what the desk asks for, and who may ask', async () => {
    const p = await patient('hiu.patient6@sbx');
    const sent = initCalls().length;
    await ask(p, { hiTypes: [] }).expect(400);
    await ask(p, { hiTypes: ['Nonsense'] }).expect(400);
    await ask(p, { purposeCode: 'NOPE' }).expect(400);
    await ask(p, { rangeFrom: TO, rangeTo: FROM }).expect(400);
    await ask(p, { dataEraseAt: '2030-05-14T00:00:00.000Z' }).expect(400);
    await ask(p, {}, tok.rec).expect(403);
    await ask(p, {}, tok.nurse).expect(403);
    await call('get', '/api/v1/abdm/hiu/consent-requests', tok.rec).expect(403);
    expect(initCalls()).toHaveLength(sent); // nothing reached ABDM
    // A patient with no ABHA address cannot be asked about.
    const bare = await call('post', '/api/v1/patients', tok.rec, { fullName: 'No Abha', dateOfBirth: '1990-01-01', gender: 'MALE', phone: `+91${phone++}`, facilityId: f1 });
    await ask(bare.body.id).expect(409);
  });

  describe('callbacks and the push address', () => {
    const cb = (route: string, body: object, headers: Record<string, string | undefined> = {}) => {
      let r = ctx.http().post(`/api/v3/${route}`).set('REQUEST-ID', headers['REQUEST-ID'] ?? randomUUID()).set('X-HIU-ID', headers['X-HIU-ID'] ?? HIU).set('TIMESTAMP', headers.TIMESTAMP ?? ctx.clock.current.toISOString());
      if (headers.Authorization !== '') r = r.set('Authorization', headers.Authorization ?? 'Bearer x');
      return r.send(body);
    };

    it('refuses a callback with no token, a stale time, or for a facility we do not serve', async () => {
      const body = { consentRequest: { id: 'x' }, response: { requestId: randomUUID() } };
      await cb('hiu/consent/request/on-init', body, { Authorization: '' }).expect(400);
      await cb('hiu/consent/request/on-init', body, { TIMESTAMP: '2020-01-01T00:00:00.000Z' }).expect(400);
      await cb('hiu/consent/request/on-init', body, { 'X-HIU-ID': 'NOT-OURS' }).expect(404);
    });

    it('handles the same REQUEST-ID once: a repeated notice changes nothing and is not an error', async () => {
      const p = await patient('pending.twice@sbx');
      const row = (await ask(p).expect(201)).body;
      const notice = { notification: { consentRequestId: row.consentRequestId, status: 'DENIED', reason: null, consentArtefacts: [] } };
      const rid = randomUUID();
      await cb('hiu/consent/request/notify', notice, { 'REQUEST-ID': rid }).expect(200);
      await cb('hiu/consent/request/notify', { ...notice, notification: { ...notice.notification, status: 'GRANTED' } }, { 'REQUEST-ID': rid }).expect(200);
      expect((await call('get', `/api/v1/abdm/hiu/consent-requests/${row.id}`, tok.doc)).body.status).toBe('DENIED');
    });

    it('never moves a finished request back: a late GRANTED after DENIED is ignored', async () => {
      const p = await patient('pending.late@sbx');
      const row = (await ask(p).expect(201)).body;
      const notice = (status: string, ids: string[] = []) => ({ notification: { consentRequestId: row.consentRequestId, status, reason: null, consentArtefacts: ids.map((id) => ({ id })) } });
      await cb('hiu/consent/request/notify', notice('DENIED')).expect(200);
      await cb('hiu/consent/request/notify', notice('GRANTED', [randomUUID()])).expect(200);
      expect((await call('get', `/api/v1/abdm/hiu/consent-requests/${row.id}`, tok.doc)).body.status).toBe('DENIED');
    });

    it('rejects an artefact that names another patient, another HIU or wider record types', async () => {
      const p = await patient('pending.wrong@sbx');
      const row = (await ask(p).expect(201)).body;
      const artefactId = randomUUID();
      await cb('hiu/consent/request/notify', { notification: { consentRequestId: row.consentRequestId, status: 'GRANTED', reason: null, consentArtefacts: [{ id: artefactId }] } }).expect(200);
      await mock.settled();
      const detail = (over: object) => ({
        consent: {
          status: 'GRANTED', signature: 'c2ln',
          consentDetail: {
            consentId: artefactId, hiu: { id: HIU, name: 'x' }, patient: { id: 'pending.wrong@sbx' }, hiTypes: ['OPConsultation'], purpose: { code: 'CAREMGT' },
            permission: { accessMode: 'VIEW', dateRange: { from: FROM, to: TO }, dataEraseAt: ERASE }, ...over,
          },
        },
        error: null, response: { requestId: randomUUID() },
      });
      for (const bad of [{ patient: { id: 'someone.else@sbx' } }, { hiu: { id: 'OTHER-HIU', name: 'x' } }, { hiTypes: ['Invoice'] }]) {
        await cb('hiu/consent/on-fetch', detail(bad)).expect(200);
        expect((await ctx.prisma.hiuConsentArtefact.findUniqueOrThrow({ where: { artefactId } })).status).toBe('NOTIFIED');
      }
      await cb('hiu/consent/on-fetch', detail({})).expect(200);
      expect((await ctx.prisma.hiuConsentArtefact.findUniqueOrThrow({ where: { artefactId } })).status).toBe('GRANTED');
    });

    it('accepts pushed records only at the secret address, with a token and the right transaction', async () => {
      const push = (token: string, body: object, auth = 'Bearer hip') => {
        const r = ctx.http().post(`/api/v1/hiu/data-push/${token}`);
        return (auth ? r.set('Authorization', auth) : r).send(body);
      };
      await push('A'.repeat(32), { transactionId: 'x' }).expect(404);
      const p = await patient('hiu.patient7@sbx');
      const artefact = (await ask(p).expect(201)).body.artefacts[0];
      const req = (await call('post', `/api/v1/abdm/hiu/artefacts/${artefact.id}/request-data`, tok.doc, {}).expect(202)).body;
      const row = await ctx.prisma.hiuDataRequest.findUniqueOrThrow({ where: { id: req.id } });
      await push(row.pushToken, {}, '').expect(400); // no token
      await push(row.pushToken, { transactionId: 'x' }).expect(400); // another transaction
      await push(row.pushToken, { transactionId: row.transactionId }).expect(409); // the transfer is closed: nothing more is accepted
    });
  });
});
