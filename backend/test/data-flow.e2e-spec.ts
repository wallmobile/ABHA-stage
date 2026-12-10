import { createHash, randomUUID } from 'node:crypto';
import { ABDM_MOCK, type MockAbdm } from '../src/abdm/client/mock-transport';
import { DataFlowService } from '../src/abdm/hip/data-flow.service';
import { decrypt, generateKeyMaterial } from '../src/abdm/hip/fidelius';
import { HipLinkingService } from '../src/abdm/hip/linking.service';
import { STRONG_PW, SUPER, TestCtx, bearer, bootstrap, tokensFor } from './helpers';

// Clock frozen at Wed 2030-05-15 07:30 IST (02:00 UTC). ABDM and the HIU are played by this test; the simulator answers our calls.
const BASE_SLOT = Date.parse('2030-05-15T03:30:00.000Z');
const slotIso = (i: number) => new Date(BASE_SLOT + i * 15 * 60_000).toISOString();
const HIP = 'IN2910000077';
const PUSH = 'https://hiu.example.test/health-information/transfer';
// The X.509 envelope of a Curve25519 (Weierstrass) public key, as in the Fidelius README; the point follows the prefix.
const SPKI_PREFIX = Buffer.from('MIIBMTCB6gYHKoZIzj0CATCB3gIBATArBgcqhkjOPQEBAiB/////////////////////////////////////////7TBEBCAqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqYSRShRAQge0Je0Je0Je0Je0Je0Je0Je0Je0Je0Je0JgtenHcQyGQEQQQqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq0kWiCuGaG4oIa04B7dLHdI0UySPU1+bXxhsinpxaJ+ztPZAiAQAAAAAAAAAAAAAAAAAAAAFN753qL3nNZYEmMaXPXT7QIBCANCAAQ', 'base64');
const spki = (rawPublicKey: string) => Buffer.concat([SPKI_PREFIX.subarray(0, SPKI_PREFIX.length - 1), Buffer.from(rawPublicKey, 'base64')]).toString('base64');

describe('M2 step 11: consent and encrypted data transfer (e2e, simulator)', () => {
  let ctx: TestCtx;
  let linking: HipLinkingService;
  let flow: DataFlowService;
  let mock: MockAbdm;
  let admin: string;
  let f1: string;
  const tok: Record<string, string> = {};
  const id: Record<string, string> = {};
  let slot = 0;
  let phone = 9830000000;

  const call = (method: 'get' | 'post' | 'put', path: string, token: string, body?: object) => {
    const r = ctx.http()[method](path).set(bearer(token));
    return body === undefined ? r : r.send(body);
  };
  const contexts = async (patient: string) => (await call('get', `/api/v1/patients/${patient}/care-contexts`, tok.doc).expect(200)).body.items as any[];
  const fromAbdm = (route: string, body: object, headers: Record<string, string> = {}) => {
    const requestId = randomUUID();
    let r = ctx.http().post(`/api/v3/${route}`).set('Authorization', 'Bearer hiecm').set('REQUEST-ID', requestId).set('X-HIP-ID', HIP).set('TIMESTAMP', ctx.clock.current.toISOString());
    for (const [k, v] of Object.entries(headers)) r = r.set(k, v);
    return { requestId, res: r.send(body) };
  };
  const answerTo = (requestId: string) => mock.calls.find((c) => c.body?.response?.requestId === requestId);
  const pushes = () => mock.calls.filter((c) => c.url.endsWith('/health-information/transfer'));
  const notifies = () => mock.calls.filter((c) => c.url.endsWith('/health-information/notify'));

  async function staff(key: string, role: string) {
    const email = `${key}@psi-hospital.test`;
    const r = await call('post', '/api/v1/users', admin, { email, fullName: `Staff ${key}`, password: STRONG_PW, role, facilityIds: [f1] });
    expect(r.status).toBe(201);
    id[key] = r.body.id;
    tok[key] = (await tokensFor(ctx, email, STRONG_PW, 'psi-hospital')).accessToken;
  }
  async function patient(name = `Consent Patient ${phone}`) {
    const p = await call('post', '/api/v1/patients', tok.rec, { fullName: name, dateOfBirth: '1984-04-04', gender: 'MALE', phone: `+91${phone++}`, facilityId: f1 });
    expect(p.status).toBe(201);
    return p.body.id as string;
  }
  async function visit(p: string) {
    const a = await call('post', '/api/v1/appointments', tok.rec, { patientId: p, doctorId: id.doc, facilityId: f1, startsAt: slotIso(slot++) });
    await call('post', `/api/v1/appointments/${a.body.id}/check-in`, tok.rec, {}).expect(200);
    const enc = (await call('post', '/api/v1/encounters', tok.doc, { appointmentId: a.body.id }).expect(201)).body.id;
    await call('post', `/api/v1/encounters/${enc}/diagnoses`, tok.doc, { description: 'Gout', type: 'PRIMARY' }).expect(201);
    await call('post', `/api/v1/encounters/${enc}/prescriptions`, tok.doc, { items: [{ medicineName: 'Colchicine 0.5 mg', dose: '1 tablet', frequency: 'BD', durationDays: 5, quantity: 10 }] }).expect(201);
    await call('post', `/api/v1/encounters/${enc}/complete`, tok.doc, {}).expect(200);
    await linking.idle();
  }
  const consentNotice = (artefactId: string, refs: string[], over: Record<string, unknown> = {}, status = 'GRANTED') => ({
    notification: {
      status, consentId: artefactId, grantAcknowledgement: false, signature: 'c2lnbmF0dXJl',
      consentDetail: {
        schemaVersion: 'v3', consentId: artefactId, createdAt: '2030-05-15T01:00:00.000Z', patient: { id: 'p@sbx' },
        careContexts: refs.map((careContextReference) => ({ patientReference: 'p@sbx', careContextReference })),
        purpose: { text: 'Care Management', code: 'CAREMGT', refUri: 'www.abc.com' }, hip: { id: HIP, name: 'Psi' }, hiu: { id: 'hiu-1', name: 'Dr. Kapoor Clinic' },
        consentManager: { id: 'sbx' }, requester: { name: 'Dr. Kapoor', identifier: { value: 'REG1', type: 'MH1001', system: 'https://www.sample.com' } },
        hiTypes: ['OPConsultation', 'Prescription'],
        permission: { accessMode: 'VIEW', dateRange: { from: '2030-05-01T00:00:00.000Z', to: '2030-05-31T23:59:59.000Z' }, dataEraseAt: '2030-06-30T00:00:00.000Z', frequency: { unit: 'HOUR', value: 1, repeats: 0 } },
        ...over,
      },
    },
  });
  const grant = async (artefactId: string, refs: string[], over: Record<string, unknown> = {}) => {
    const { requestId, res } = fromAbdm('consent/request/hip/notify', consentNotice(artefactId, refs, over));
    await res.expect(202);
    await flow.idle();
    return answerTo(requestId)!;
  };
  const revoke = async (artefactId: string) => {
    // A revocation carries the consent id and no consent detail.
    const { requestId, res } = fromAbdm('consent/request/hip/notify', { notification: { status: 'REVOKED', consentId: artefactId, grantAcknowledgement: false } });
    await res.expect(202);
    await flow.idle();
    return answerTo(requestId)!;
  };
  const hiuKeys = generateKeyMaterial();
  const dataRequest = async (artefactId: string, over: Record<string, any> = {}) => {
    const transactionId = randomUUID();
    const { requestId, res } = fromAbdm('hip/health-information/request', {
      transactionId,
      hiRequest: {
        consent: { id: artefactId }, dateRange: { from: '2030-05-01T00:00:00.000Z', to: '2030-05-31T23:59:59.000Z' }, dataPushUrl: PUSH,
        keyMaterial: { cryptoAlg: 'ECDH', curve: 'Curve25519', dhPublicKey: { expiry: '2030-05-16T00:00:00.000Z', parameters: 'Ephemeral public key', keyValue: spki(hiuKeys.publicKey) }, nonce: hiuKeys.nonce },
        ...over,
      },
    });
    await res.expect(202);
    await flow.idle();
    return { transactionId, requestId, answer: answerTo(requestId)! };
  };
  const decryptPage = (page: any) => {
    const e = page.entries[0];
    const plain = decrypt(e.content, hiuKeys, { publicKey: page.keyMaterial.dhPublicKey.keyValue, nonce: page.keyMaterial.nonce });
    return { text: plain.toString('utf8'), json: JSON.parse(plain.toString('utf8')), entry: e };
  };

  beforeAll(async () => {
    ctx = await bootstrap();
    linking = ctx.app.get(HipLinkingService);
    flow = ctx.app.get(DataFlowService);
    mock = ctx.app.get(ABDM_MOCK);
    const superToken = (await tokensFor(ctx, SUPER.email, SUPER.password)).accessToken;
    await call('post', '/api/v1/tenants', superToken, { name: 'psi-hospital', code: 'psi-hospital', admin: { email: 'admin@psi-hospital.test', fullName: 'Admin', password: STRONG_PW } }).expect(201);
    admin = (await tokensFor(ctx, 'admin@psi-hospital.test', STRONG_PW, 'psi-hospital')).accessToken;
    f1 = (await call('post', '/api/v1/facilities', admin, { name: 'Psi Main', code: 'MAIN' })).body.id;
    await call('put', `/api/v1/abdm/facilities/${f1}`, superToken, { hipId: HIP }).expect(200);
    for (const [k, r] of [['doc', 'DOCTOR'], ['rec', 'RECEPTIONIST'], ['nurse', 'NURSE']] as const) await staff(k, r);
    await call('put', `/api/v1/doctors/${id.doc}/schedules`, admin, { facilityId: f1, entries: [{ dayOfWeek: 3, start: '09:00', end: '17:00', slotMinutes: 15 }] }).expect(200);
  });

  beforeEach(() => {
    mock.setTransferStatus(202);
    mock.setTransferHook(undefined);
  });

  afterAll(async () => {
    await ctx.app.close();
  });

  it('HIP_INIT_SHARE_CARECONTEXT: stores the consent, acknowledges the request, and sends each record encrypted', async () => {
    const p = await patient();
    await visit(p);
    const [c] = await contexts(p);
    const artefactId = randomUUID();

    // 1-2. The consent notice: stored (whole, encrypted, signature unverified) and acknowledged with its id.
    const ack = await grant(artefactId, [c.referenceNumber, 'not-ours-1']);
    expect(ack.body).toMatchObject({ acknowledgement: { status: 'OK', consentId: artefactId }, response: { requestId: expect.any(String) } });
    expect(ack.url).toMatch(/\/api\/hiecm\/consent\/v3\/request\/hip\/on-notify$/);
    const stored = await ctx.prisma.consent.findUniqueOrThrow({ where: { artefactId } });
    expect(stored).toMatchObject({ status: 'GRANTED', signature: 'UNVERIFIED', hiuId: 'hiu-1', purposeCode: 'CAREMGT', patientId: p, careContextRefs: [c.referenceNumber] });
    expect(stored.detailEnc).not.toContain('Kapoor');
    expect(stored.signatureEnc).not.toContain('c2lnbmF0dXJl');

    // 3-4. The data request: acknowledged with the same transaction id.
    const req = await dataRequest(artefactId);
    expect(req.answer.body).toMatchObject({ hiRequest: { transactionId: req.transactionId, sessionStatus: 'ACKNOWLEDGED' }, response: { requestId: req.requestId } });

    // 5. One page per record, encrypted with fresh keys, pushed straight to the HIU with the gateway token.
    const sent = pushes().filter((x) => x.body.transactionId === req.transactionId);
    expect(sent).toHaveLength(2);
    expect(sent.every((x) => x.url === PUSH && /^Bearer \S+/.test(x.headers.Authorization!))).toBe(true);
    // Never followed to another host: the gateway token travels with the push.
    expect(sent.every((x) => x.redirect === 'error')).toBe(true);
    expect(mock.calls.every((x) => x.redirect === 'error')).toBe(true);
    expect(sent.map((x) => [x.body.pageNumber, x.body.pageCount])).toEqual([[0, 2], [1, 2]]);
    expect(new Set(sent.map((x) => x.body.keyMaterial.nonce)).size).toBe(2); // fresh key material per page
    expect(new Set(sent.map((x) => x.body.keyMaterial.dhPublicKey.keyValue)).size).toBe(2);
    const types = [];
    for (const page of sent) {
      expect(page.body.keyMaterial).toMatchObject({ cryptoAlg: 'ECDH', curve: 'Curve25519', dhPublicKey: { parameters: 'Curve25519/32byte random key' } });
      expect(page.body.entries).toHaveLength(1);
      const { json, text, entry } = decryptPage(page.body);
      expect(entry).toMatchObject({ media: 'application/fhir+json', careContextReference: c.referenceNumber });
      expect(entry.checksum).toBe(createHash('md5').update(text).digest('hex'));
      expect(entry.content).not.toContain('Colchicine');
      expect(json).toMatchObject({ resourceType: 'Bundle', type: 'document' });
      types.push(json.entry[0].resource.type.coding[0].display);
    }
    expect(types.sort()).toEqual(['Clinical consultation report', 'Prescription record']);

    // 6. Everything pushed lies inside the stored consent.
    expect(sent.every((x) => stored.careContextRefs.includes(x.body.entries[0].careContextReference))).toBe(true);
    // 7. ABDM is told it was delivered, per care context.
    const done = notifies().find((x) => x.body.notification.transactionId === req.transactionId)!;
    expect(done.body.notification).toMatchObject({
      consentId: artefactId, notifier: { type: 'HIP', id: HIP },
      statusNotification: { sessionStatus: 'TRANSFERRED', hipId: HIP, statusResponses: [{ careContextReference: c.referenceNumber, hiStatus: 'DELIVERED', description: 'Data sent successfully' }] },
    });
    const t = await ctx.prisma.dataTransfer.findFirstOrThrow({ where: { transactionId: req.transactionId } });
    expect(t).toMatchObject({ status: 'TRANSFERRED', pageCount: 2, pagesSent: 2, dataPushHost: 'hiu.example.test' });
    expect(JSON.stringify(t.sent)).not.toMatch(/Colchicine|Gout/);
    const audit = await ctx.prisma.auditLog.findMany({ where: { resourceId: stored.id }, select: { action: true } });
    expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(['consent.received', 'transfer.requested', 'transfer.transferred']));
  });

  it('sends only what the consent covers: its HI types, its care contexts and the dates asked for', async () => {
    const p = await patient();
    await visit(p);
    await visit(p);
    const [second, first] = await contexts(p);
    const before = pushes().length;

    // Prescriptions of the first visit only.
    const only = randomUUID();
    await grant(only, [first.referenceNumber], { hiTypes: ['Prescription'] });
    const r1 = await dataRequest(only);
    const pages = pushes().slice(before).filter((x) => x.body.transactionId === r1.transactionId);
    expect(pages).toHaveLength(1);
    expect(decryptPage(pages[0]!.body).json.entry[0].resource.type.coding[0].display).toBe('Prescription record');
    expect(pages[0]!.body.entries[0].careContextReference).toBe(first.referenceNumber);

    // A request for a range outside the consent is refused and nothing is sent.
    const mark = pushes().length;
    const wide = await dataRequest(only, { dateRange: { from: '2030-04-01T00:00:00.000Z', to: '2030-05-31T23:59:59.000Z' } });
    expect(wide.answer.body.error.code).toBe('HIP-RANGE-OUTSIDE-CONSENT');
    expect(wide.answer.body.hiRequest.sessionStatus).toBeUndefined();
    // A narrow range that excludes the visit leaves nothing to send.
    const none = await dataRequest(only, { dateRange: { from: '2030-05-20T00:00:00.000Z', to: '2030-05-21T00:00:00.000Z' } });
    expect(none.answer.body.error.code).toBe('HIP-NO-RECORDS');
    expect(pushes().length).toBe(mark);
    expect(second.referenceNumber).not.toBe(first.referenceNumber);
  });

  it('refuses a consent that is revoked, expired, unknown, another facility\'s or not for our records', async () => {
    const p = await patient();
    await visit(p);
    const [c] = await contexts(p);
    const mark = pushes().length;

    const revoked = randomUUID();
    await grant(revoked, [c.referenceNumber]);
    const ack = await revoke(revoked);
    expect(ack.body.acknowledgement).toEqual({ status: 'OK', consentId: revoked });
    expect((await dataRequest(revoked)).answer.body.error.code).toBe('HIP-CONSENT-REVOKED');
    // A repeated grant, or one arriving late, cannot bring a revoked consent back.
    await grant(revoked, [c.referenceNumber]);
    expect((await ctx.prisma.consent.findUniqueOrThrow({ where: { artefactId: revoked } })).status).toBe('REVOKED');

    // A revocation that overtook its grant still stands when the grant arrives.
    const early = randomUUID();
    await revoke(early); // not known yet: nothing to change, but remembered
    await grant(early, [c.referenceNumber]);
    expect((await ctx.prisma.consent.findUniqueOrThrow({ where: { artefactId: early } })).status).toBe('REVOKED');
    expect((await dataRequest(early)).answer.body.error.code).toBe('HIP-CONSENT-REVOKED');

    // Expired by the clock even though no notice came.
    const short = randomUUID();
    await grant(short, [c.referenceNumber], { permission: { accessMode: 'VIEW', dateRange: { from: '2030-05-01T00:00:00.000Z', to: '2030-05-31T23:59:59.000Z' }, dataEraseAt: '2030-05-15T03:00:00.000Z', frequency: { unit: 'HOUR', value: 1, repeats: 0 } } });
    const real = ctx.clock.current;
    try {
      ctx.clock.current = new Date('2030-05-15T03:30:00.000Z');
      expect((await dataRequest(short)).answer.body.error.code).toBe('HIP-CONSENT-EXPIRED');
    } finally {
      ctx.clock.current = real;
    }

    expect((await dataRequest(randomUUID())).answer.body.error.code).toBe('HIP-UNKNOWN-CONSENT');

    // A consent that names another HIP, or care contexts we do not hold, is not stored at all.
    for (const [over, refs] of [[{ hip: { id: 'IN0000000001', name: 'Other' } }, [c.referenceNumber]], [{}, ['nobody-knows-this']]] as const) {
      const id2 = randomUUID();
      await grant(id2, [...refs], over);
      expect(await ctx.prisma.consent.findUnique({ where: { artefactId: id2 } })).toBeNull();
      expect((await dataRequest(id2)).answer.body.error.code).toBe('HIP-UNKNOWN-CONSENT');
    }
    expect(pushes().length).toBe(mark);
  });

  it('refuses a data push address that is not safe, and key material that cannot be used', async () => {
    const p = await patient();
    await visit(p);
    const [c] = await contexts(p);
    const artefactId = randomUUID();
    await grant(artefactId, [c.referenceNumber]);
    const mark = pushes().length;
    const goodKey = { cryptoAlg: 'ECDH', curve: 'Curve25519', dhPublicKey: { expiry: '2030-05-16T00:00:00.000Z', parameters: 'x', keyValue: spki(hiuKeys.publicKey) }, nonce: hiuKeys.nonce };

    for (const dataPushUrl of ['http://hiu.example.test/x', 'https://169.254.169.254/latest/meta-data', 'https://127.0.0.1:8080/x', 'https://user:pw@hiu.example.test/x', 'https://localhost/x', 'not a url']) {
      expect((await dataRequest(artefactId, { dataPushUrl })).answer.body.error.code).toBe('HIP-BAD-DATA-PUSH-URL');
    }
    const off = generateKeyMaterial();
    const badKeys: Record<string, any>[] = [
      { ...goodKey, curve: 'secp256r1' }, { ...goodKey, cryptoAlg: 'RSA' }, { ...goodKey, nonce: 'c2hvcnQ=' }, { ...goodKey, nonce: undefined },
      { ...goodKey, dhPublicKey: { ...goodKey.dhPublicKey, keyValue: (() => { const raw = Buffer.from(spki(off.publicKey), 'base64'); raw[raw.length - 1] ^= 1; return raw.toString('base64'); })() } }, // not a point on the curve
      { ...goodKey, dhPublicKey: { ...goodKey.dhPublicKey, expiry: '2030-05-01T00:00:00.000Z' } }, // key already expired
      {},
    ];
    for (const keyMaterial of badKeys) expect((await dataRequest(artefactId, { keyMaterial })).answer.body.error.code).toBe('HIP-BAD-KEY-MATERIAL');
    expect(pushes().length).toBe(mark);
    // The same transaction cannot be requested twice.
    const ok = await dataRequest(artefactId);
    const again = fromAbdm('hip/health-information/request', { transactionId: ok.transactionId, hiRequest: { consent: { id: artefactId }, dateRange: { from: '2030-05-01T00:00:00.000Z', to: '2030-05-31T23:59:59.000Z' }, dataPushUrl: PUSH, keyMaterial: goodKey } });
    await again.res.expect(202);
    await flow.idle();
    expect(answerTo(again.requestId)!.body.error.code).toBe('HIP-BAD-REQUEST');
    expect(pushes().filter((x) => x.body.transactionId === ok.transactionId)).toHaveLength(2);
  });

  it('stops at once when the consent is revoked in the middle of a transfer', async () => {
    const p = await patient();
    await visit(p);
    const [c] = await contexts(p);
    const artefactId = randomUUID();
    await grant(artefactId, [c.referenceNumber]);
    let pages = 0;
    // The patient revokes in the PHR app right after the first page is accepted.
    mock.setTransferHook(async () => {
      // Sent while the transfer job is running, so it must not wait for the queue to go idle.
      if (++pages === 1) await fromAbdm('consent/request/hip/notify', { notification: { status: 'REVOKED', consentId: artefactId, grantAcknowledgement: false } }).res.expect(202);
    });
    const req = await dataRequest(artefactId);
    expect(pushes().filter((x) => x.body.transactionId === req.transactionId)).toHaveLength(1);
    const t = await ctx.prisma.dataTransfer.findFirstOrThrow({ where: { transactionId: req.transactionId } });
    expect(t).toMatchObject({ status: 'FAILED', reason: 'The consent was revoked', pagesSent: 1 });
    const note = notifies().find((x) => x.body.notification.transactionId === req.transactionId)!;
    expect(note.body.notification.statusNotification.sessionStatus).toBe('FAILED');
    expect(note.body.notification.statusNotification.statusResponses[0].hiStatus).toBe('ERRORED');
  });

  it('is never "transferred" unless the receiving side accepted every page', async () => {
    const p = await patient();
    await visit(p);
    const [c] = await contexts(p);
    const artefactId = randomUUID();
    await grant(artefactId, [c.referenceNumber]);
    mock.setTransferStatus(400); // the HIU refuses the page
    const req = await dataRequest(artefactId);
    const t = await ctx.prisma.dataTransfer.findFirstOrThrow({ where: { transactionId: req.transactionId } });
    expect(t).toMatchObject({ status: 'FAILED', pagesSent: 0, reason: 'The receiving system did not accept page 1 of 2 (HTTP 400)' });
    expect(notifies().find((x) => x.body.notification.transactionId === req.transactionId)!.body.notification.statusNotification.sessionStatus).toBe('FAILED');
  });

  it('checks every request before reading it, keeps it encrypted, and handles a repeat once', async () => {
    const p = await patient();
    await visit(p);
    const [c] = await contexts(p);
    const body = consentNotice(randomUUID(), [c.referenceNumber]);
    await fromAbdm('consent/request/hip/notify', body, { Authorization: '' }).res.expect(400);
    await fromAbdm('consent/request/hip/notify', body, { 'X-HIP-ID': 'IN0000000009' }).res.expect(404);
    await fromAbdm('consent/request/hip/notify', body, { TIMESTAMP: '2030-01-01T00:00:00Z' }).res.expect(400);
    await fromAbdm('hip/health-information/request', { hiRequest: {} }).res.expect(400); // no transaction id

    const requestId = randomUUID();
    const send = () => ctx.http().post('/api/v3/consent/request/hip/notify')
      .set('Authorization', 'Bearer hiecm').set('REQUEST-ID', requestId).set('X-HIP-ID', HIP).set('TIMESTAMP', ctx.clock.current.toISOString()).send(body);
    await send().expect(202);
    await send().expect(202);
    await flow.idle();
    expect(mock.calls.filter((x) => x.body?.response?.requestId === requestId)).toHaveLength(1);
    const stored = await ctx.prisma.inboundRequest.findUniqueOrThrow({ where: { requestId } });
    expect(stored).toMatchObject({ kind: 'CONSENT_NOTIFY', status: 'ANSWERED', outcome: 'GRANTED' });
    expect(stored.payloadEnc).not.toContain('Kapoor');
    expect(stored.headerNames.join(' ')).not.toContain('hiecm');
    expect(await ctx.prisma.consent.count({ where: { artefactId: body.notification.consentId } })).toBe(1);
  });

  it('shows clinical staff the consents and transfers of their patient, never the signature or content', async () => {
    const p = await patient();
    await visit(p);
    const [c] = await contexts(p);
    const artefactId = randomUUID();
    await grant(artefactId, [c.referenceNumber]);
    const req = await dataRequest(artefactId);
    const r = await call('get', `/api/v1/patients/${p}/abdm-consents`, tok.doc).expect(200);
    expect(r.body.consents).toHaveLength(1);
    expect(r.body.consents[0]).toMatchObject({
      status: 'GRANTED', effectiveStatus: 'GRANTED', signature: 'UNVERIFIED', hiuName: 'Dr. Kapoor Clinic', purposeText: 'Care Management', hiTypes: ['OPConsultation', 'Prescription'],
      transfers: [{ transactionId: req.transactionId, status: 'TRANSFERRED', pagesSent: 2, pageCount: 2 }],
    });
    expect(JSON.stringify(r.body)).not.toMatch(/c2lnbmF0dXJl|Colchicine|Gout|detailEnc|signatureEnc/);
    await call('get', `/api/v1/patients/${p}/abdm-consents`, tok.rec).expect(200); // ABHA desk may see the existence of consents
    await call('get', `/api/v1/patients/${randomUUID()}/abdm-consents`, tok.doc).expect(404);
  });
});
