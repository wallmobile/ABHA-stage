/**
 * ABDM M1 against the SIMULATED ABDM transport. These tests prove our behaviour and the request format we send;
 * they do not prove anything about the real ABDM sandbox.
 */
import { randomUUID } from 'node:crypto';
import { ABDM_FETCH, type AbdmFetch } from '../src/abdm/client/abdm-client';
import { MOCK_ABHA, MOCK_OTP, createMockAbdm } from '../src/abdm/client/mock-transport';
import { ScanShareService } from '../src/abdm/scan-share.service';
import { STRONG_PW, SUPER, TestCtx, bearer, bootstrap, tokensFor } from './helpers';

const mock = createMockAbdm();
let networkFault: 'none' | 'network' | 'timeout' = 'none';
const transport: AbdmFetch = (url, init) => {
  if (networkFault === 'network') return Promise.reject(new TypeError('fetch failed'));
  if (networkFault === 'timeout') return Promise.reject(Object.assign(new Error('aborted'), { name: 'TimeoutError' }));
  return mock.fetch(url, init);
};

const CONSENT = {
  aadhaarSharing: true, recordLinking: true, recordSharing: true, anonymisedUse: true, workerConfirmed: true, beneficiaryConfirmed: true,
};
const HIP = 'IN2910000001';

describe('ABDM M1 (e2e, simulated ABDM)', () => {
  let ctx: TestCtx;
  let superToken: string;
  let admin: string;
  let reception: string;
  let doctor: string;
  let otherReception: string;
  let f1: string;
  let shares: ScanShareService;

  const post = (path: string, token: string, body: object = {}) => ctx.http().post(path).set(bearer(token)).send(body);
  const get = (path: string, token: string) => ctx.http().get(path).set(bearer(token));
  const later = (ms: number) => (ctx.clock.current = new Date(ctx.clock.current.getTime() + ms));

  async function tenant(code: string) {
    const r = await post('/api/v1/tenants', superToken, { name: code, code, admin: { email: `admin@${code}.test`, fullName: 'Admin', password: STRONG_PW } });
    expect(r.status).toBe(201);
    const a = (await tokensFor(ctx, `admin@${code}.test`, STRONG_PW, code)).accessToken;
    const facility = (await post('/api/v1/facilities', a, { name: 'Main', code: 'MAIN' })).body.id as string;
    const staff = async (role: string) => {
      const email = `${role.toLowerCase()}@${code}.test`;
      expect((await post('/api/v1/users', a, { email, fullName: `Staff ${role}`, password: STRONG_PW, role, facilityIds: [facility] })).status).toBe(201);
      return (await tokensFor(ctx, email, STRONG_PW, code)).accessToken;
    };
    return { admin: a, facility, staff };
  }

  async function verify(method = 'ABHA_OTP', extra: object = { abhaNumber: MOCK_ABHA }, token = reception) {
    const start = await post('/api/v1/abdm/verify/otp', token, { facilityId: f1, method, ...extra });
    expect(start.status).toBe(201);
    expect(start.body.status).toBe('PENDING');
    return post(`/api/v1/abdm/verify/${start.body.id}/confirm`, token, { otp: MOCK_OTP });
  }

  const register = (body: object) =>
    post('/api/v1/patients', reception, { facilityId: f1, gender: 'FEMALE', dateOfBirth: '1991-07-05', confirmDuplicate: true, ...body });

  function share(over: { patient?: object; requestId?: string; counter?: string; hip?: string; auth?: boolean; timestamp?: string } = {}) {
    const hip = over.hip ?? HIP;
    const req = ctx.http().post('/api/v3/hip/patient/share')
      .set('REQUEST-ID', over.requestId ?? randomUUID())
      .set('X-HIP-ID', hip)
      .set('TIMESTAMP', over.timestamp ?? ctx.clock.current.toISOString());
    if (over.auth !== false) req.set('Authorization', 'Bearer gateway-token');
    return req.send({
      intent: 'PROFILE_SHARE',
      metaData: { hipId: hip, context: over.counter ?? 'OPD1', hprId: null, latitude: null, longitude: null },
      profile: {
        patient: {
          abhaNumber: '91-5555-6666-7777', abhaAddress: 'ravi.k@sbx', name: 'Ravi Kumar Synthetic', gender: 'M',
          dayOfBirth: '9', monthOfBirth: '3', yearOfBirth: '1979', phoneNumber: '9111100000',
          address: { line: 'Test Road', district: 'Pune', state: 'MH', pincode: '411001' },
          ...over.patient,
        },
      },
    });
  }
  const queue = async () => (await get(`/api/v1/abdm/scan-share/requests?facilityId=${f1}&pageSize=50`, reception)).body.items as any[];
  const onShares = () => mock.calls.filter((c) => c.url.endsWith('/patient-share/v3/on-share'));

  beforeAll(async () => {
    ctx = await bootstrap((b) => b.overrideProvider(ABDM_FETCH).useValue(transport));
    shares = ctx.app.get(ScanShareService);
    superToken = (await tokensFor(ctx, SUPER.email, SUPER.password)).accessToken;
    const a = await tenant('abha-one');
    admin = a.admin;
    f1 = a.facility;
    reception = await a.staff('RECEPTIONIST');
    doctor = await a.staff('DOCTOR');
    const b = await tenant('abha-two');
    otherReception = await b.staff('RECEPTIONIST');
  });

  afterAll(async () => {
    await ctx.app.close();
  });

  describe('ABHA creation', () => {
    const start = (aadhaar: string, consent: object = CONSENT) =>
      post('/api/v1/abdm/enrol/otp', reception, { facilityId: f1, aadhaar, consent });

    it('refuses an invalid Aadhaar number or missing consent without calling ABDM', async () => {
      const before = mock.calls.length;
      expect((await start('12345')).status).toBe(400);
      expect((await start('111122223333', { ...CONSENT, recordSharing: false })).status).toBe(400);
      expect(mock.calls.length).toBe(before);
    });

    it('creates an ABHA, sends the documented request and never stores Aadhaar or OTP', async () => {
      const s = await start('111122223333');
      expect(s.status).toBe(201);
      const done = await post(`/api/v1/abdm/enrol/${s.body.id}/verify`, reception, { otp: MOCK_OTP, mobile: '9000012345' });
      expect(done.status).toBe(200);
      expect(done.body).toMatchObject({ status: 'VERIFIED', isNew: true, simulated: true });
      expect(done.body.profile.abhaNumber).toBe('91-1111-2222-3333');

      const call = mock.calls.filter((c) => c.url.endsWith('/enrol/byAadhaar')).at(-1)!;
      expect(call.body.consent).toEqual({ code: 'abha-enrollment', version: '1.4' });
      expect(mock.decrypt(call.body.authData.otp.otpValue)).toBe(MOCK_OTP);
      expect(call.headers).toMatchObject({ Authorization: 'Bearer mock-gateway-token' });
      expect(call.headers['REQUEST-ID']).toBeDefined();
      expect(call.headers.TIMESTAMP).toBeDefined();

      const dump = JSON.stringify([
        await ctx.prisma.abhaSession.findMany(), await ctx.prisma.auditLog.findMany(), await ctx.prisma.abdmLog.findMany(),
      ]);
      for (const secret of ['111122223333', MOCK_OTP, '91-1111-2222-3333', 'mock-user-', 'mock-gateway-token']) expect(dump).not.toContain(secret);

      const card = await get(`/api/v1/abdm/sessions/${s.body.id}/card`, reception);
      expect(card.status).toBe(200);
      expect(Buffer.from(card.body.base64, 'base64').toString()).toBe('SIMULATED ABHA CARD');
    });

    it('carries on when the Aadhaar already has an ABHA', async () => {
      const s = await start('777777777777');
      const done = await post(`/api/v1/abdm/enrol/${s.body.id}/verify`, reception, { otp: MOCK_OTP, mobile: '9000012345' });
      expect(done.body).toMatchObject({ status: 'VERIFIED', isNew: false, message: 'This account already exist' });
    });

    it('keeps the transaction after a wrong OTP and expires it on an expired one', async () => {
      const s = await start('222233334444');
      const wrong = await post(`/api/v1/abdm/enrol/${s.body.id}/verify`, reception, { otp: '111111', mobile: '9000012345' });
      expect(wrong.status).toBe(422);
      expect(wrong.body).toMatchObject({ code: 'ABDM_OTP_INVALID', message: 'UIDAI Error code : 400 : Invalid Aadhaar OTP value.' });
      expect((await get(`/api/v1/abdm/sessions/${s.body.id}`, reception)).body.status).toBe('PENDING');

      const expired = await post(`/api/v1/abdm/enrol/${s.body.id}/verify`, reception, { otp: '000000', mobile: '9000012345' });
      expect(expired.status).toBe(410);
      expect((await get(`/api/v1/abdm/sessions/${s.body.id}`, reception)).body.status).toBe('EXPIRED');
    });

    it('reports rate limiting, outage, timeout and network failure', async () => {
      expect((await start('999999999999')).body.code).toBe('ABDM_RATE_LIMITED');
      expect((await start('888888888888')).status).toBe(502);
      networkFault = 'timeout';
      expect((await start('111122223333')).status).toBe(504);
      networkFault = 'network';
      const down = await start('111122223333');
      expect(down.status).toBe(502);
      expect(down.body.code).toBe('ABDM_UNAVAILABLE');
      networkFault = 'none';
    });

    it('limits resends to two, sixty seconds apart, on the same transaction', async () => {
      const s = await start('333344445555');
      const resend = () => post(`/api/v1/abdm/enrol/${s.body.id}/resend`, reception, { aadhaar: '333344445555' });
      expect((await resend()).body.code).toBe('OTP_RESEND_TOO_SOON');
      later(61_000);
      const first = await resend();
      expect(first.body.transactionReference).toBe(s.body.transactionReference);
      later(61_000);
      expect((await resend()).body.resendsLeft).toBe(0);
      later(61_000);
      const third = await resend();
      expect(third.status).toBe(429);
      expect(third.body.message).toBe('Maximum OTP resend attempts reached. Please try again after 30 mins');
    });

    it('suggests and creates an ABHA address', async () => {
      const s = await start('444455556666');
      await post(`/api/v1/abdm/enrol/${s.body.id}/verify`, reception, { otp: MOCK_OTP, mobile: '9000012345' });
      expect((await get(`/api/v1/abdm/enrol/${s.body.id}/address-suggestions`, reception)).body.suggestions).toHaveLength(3);
      expect((await post(`/api/v1/abdm/enrol/${s.body.id}/address`, reception, { abhaAddress: '.bad' })).status).toBe(400);
      const taken = await post(`/api/v1/abdm/enrol/${s.body.id}/address`, reception, { abhaAddress: 'taken.name' });
      expect(taken.status).toBe(422);
      const ok = await post(`/api/v1/abdm/enrol/${s.body.id}/address`, reception, { abhaAddress: 'asha.new91' });
      expect(ok.body.profile.abhaAddress).toBe('asha.new91@sbx');
    });
  });

  describe('ABHA verification and linking', () => {
    it('verifies only on ABDM success', async () => {
      const ok = await verify();
      expect(ok.body).toMatchObject({ status: 'VERIFIED', method: 'ABHA_OTP' });
      expect(ok.body.verifiedAt).toBeTruthy();
      expect(ok.body.profile).toMatchObject({ abhaNumber: MOCK_ABHA, fullName: 'Asha Simulated Rao', dateOfBirth: '1991-07-05' });

      expect((await post('/api/v1/abdm/verify/otp', reception, { facilityId: f1, method: 'ABHA_OTP', abhaNumber: '123' })).status).toBe(400);
      const missing = await verify('ABHA_OTP', { abhaNumber: '00-0000-0000-0000' });
      expect(missing.status).toBe(404);
    });

    it('marks a session failed or expired, and never verified from client input', async () => {
      const s = await post('/api/v1/abdm/verify/otp', reception, { facilityId: f1, method: 'AADHAAR_OTP', abhaNumber: MOCK_ABHA });
      expect((await post(`/api/v1/abdm/verify/${s.body.id}/confirm`, reception, { otp: MOCK_OTP, status: 'VERIFIED' })).status).toBe(400);
      for (let i = 0; i < 5; i++) await post(`/api/v1/abdm/verify/${s.body.id}/confirm`, reception, { otp: '111111' });
      expect((await post(`/api/v1/abdm/verify/${s.body.id}/confirm`, reception, { otp: MOCK_OTP })).status).toBe(422);
      expect((await get(`/api/v1/abdm/sessions/${s.body.id}`, reception)).body.status).toBe('FAILED');

      const t = await post('/api/v1/abdm/verify/otp', reception, { facilityId: f1, method: 'ABHA_OTP', abhaNumber: MOCK_ABHA });
      later(11 * 60_000);
      expect((await post(`/api/v1/abdm/verify/${t.body.id}/confirm`, reception, { otp: MOCK_OTP })).status).toBe(410);
      expect((await get(`/api/v1/abdm/sessions/${t.body.id}`, reception)).body.status).toBe('EXPIRED');
      reception = (await tokensFor(ctx, 'receptionist@abha-one.test', STRONG_PW, 'abha-one')).accessToken;
    });

    it('offers only the login methods ABDM lists for an address', async () => {
      const found = await post('/api/v1/abdm/address/search', reception, { facilityId: f1, abhaAddress: 'asha.rao@sbx' });
      expect(found.body.methods).toEqual(['ADDRESS_MOBILE_OTP', 'ADDRESS_AADHAAR_OTP']);
      const none = await post('/api/v1/abdm/address/search', reception, { facilityId: f1, abhaAddress: 'nouser@sbx' });
      expect(none.status).toBe(404);
    });

    it('links a verified ABHA to an existing patient, keeping identifiers separate', async () => {
      const patient = await register({ fullName: 'Asha Simulated Rao', phone: '+919000012345' });
      expect(patient.status).toBe(201);
      const session = (await verify()).body;
      expect(session.candidates.map((c: { id: string }) => c.id)).toContain(patient.body.id);

      const linked = await post(`/api/v1/abdm/patients/${patient.body.id}/link`, reception, { sessionId: session.id });
      expect(linked.status).toBe(200);
      expect(linked.body).toMatchObject({ linked: true, status: 'VERIFIED', abhaNumber: MOCK_ABHA, environment: 'mock', simulated: true });
      expect(linked.body.addresses[0]).toMatchObject({ abhaAddress: 'asha.rao@sbx', verified: true, preferred: true });
      expect(patient.body.uhid).toMatch(/^UH\d{7}$/);

      const row = await ctx.prisma.patientAbha.findUniqueOrThrow({ where: { patientId: patient.body.id } });
      expect(row.abhaNumberEnc).not.toContain(MOCK_ABHA);

      // The same ABHA cannot be attached to a second patient, and is recognised next time.
      const second = await register({ fullName: 'Someone Else', phone: '+919000099999' });
      const again = (await verify()).body;
      expect(again.existingPatient.id).toBe(patient.body.id);
      const dup = await post(`/api/v1/abdm/patients/${second.body.id}/link`, reception, { sessionId: again.id });
      expect(dup.status).toBe(409);
      expect(dup.body.code).toBe('ABHA_IN_USE');

      // A different ABHA never silently replaces the linked one.
      const other = (await verify('ABHA_OTP', { abhaNumber: '91-9999-9999-9999' })).body;
      const replace = await post(`/api/v1/abdm/patients/${patient.body.id}/link`, reception, { sessionId: other.id, confirmMismatch: true });
      expect(replace.body.code).toBe('ABHA_ALREADY_LINKED');

      expect((await ctx.prisma.auditLog.count({ where: { action: 'patient.abha.link' } }))).toBe(1);
    });

    it('asks for confirmation when name and date of birth both differ', async () => {
      const patient = await register({ fullName: 'Totally Different', phone: '+919000011111', dateOfBirth: '1960-01-01' });
      const s = (await verify('ABHA_OTP', { abhaNumber: '91-8888-8888-8888' })).body;
      // The simulator returns one address for every number, so release it before linking a second patient.
      await ctx.prisma.patientAbhaAddress.updateMany({ where: { unlinkedAt: null }, data: { unlinkedAt: ctx.clock.current } });
      const refused = await post(`/api/v1/abdm/patients/${patient.body.id}/link`, reception, { sessionId: s.id });
      expect(refused.body.code).toBe('PROFILE_MISMATCH');
      const ok = await post(`/api/v1/abdm/patients/${patient.body.id}/link`, reception, { sessionId: s.id, confirmMismatch: true });
      expect(ok.status).toBe(200);
    });

    it('enforces roles, session ownership and tenant isolation', async () => {
      const s = (await verify()).body;
      const patient = (await ctx.prisma.patientAbha.findFirstOrThrow()).patientId;
      expect((await post('/api/v1/abdm/verify/otp', doctor, { facilityId: f1, method: 'ABHA_OTP', abhaNumber: MOCK_ABHA })).status).toBe(403);
      expect((await get(`/api/v1/abdm/patients/${patient}`, doctor)).status).toBe(200);
      expect(await ctx.prisma.auditLog.count({ where: { action: 'patient.abha.read', resourceId: patient } })).toBeGreaterThan(0);
      expect((await get(`/api/v1/abdm/patients/${patient}`, otherReception)).status).toBe(404);
      expect((await get(`/api/v1/abdm/sessions/${s.id}`, otherReception)).status).toBe(404);
      expect((await post('/api/v1/abdm/verify/otp', otherReception, { facilityId: f1, method: 'ABHA_OTP', abhaNumber: MOCK_ABHA })).status).toBe(404);
    });

    it('still registers patients without ABHA exactly as before', async () => {
      const r = await register({ fullName: 'No Abha Person', phone: '+919000022222' });
      expect(r.status).toBe(201);
      expect((await get(`/api/v1/abdm/patients/${r.body.id}`, reception)).body.linked).toBe(false);
    });
  });

  describe('Scan and Register', () => {
    beforeAll(async () => {
      await ctx.prisma.patientAbhaAddress.deleteMany();
      expect((await ctx.http().put(`/api/v1/abdm/facilities/${f1}`).set(bearer(admin)).send({ hipId: HIP })).status).toBe(403);
      expect((await ctx.http().put(`/api/v1/abdm/facilities/${f1}`).set(bearer(superToken)).send({ hipId: HIP })).status).toBe(200);
      for (const code of ['OPD1', 'OPD2']) {
        expect((await post('/api/v1/abdm/counters', admin, { facilityId: f1, code, name: `Counter ${code}` })).status).toBe(201);
      }
    });

    it('builds the counter QR link in the published form', async () => {
      const cfg = await get('/api/v1/abdm/scan-share/config', reception);
      expect(cfg.body.facilities[0].counters[0].qrUrl).toBe(`https://phrsbx.abdm.gov.in/share-profile?hip-id=${HIP}&counter-id=OPD1`);
    });

    it('rejects callbacks without a bearer token, with a stale time, or for unknown facility or counter', async () => {
      expect((await share({ auth: false })).status).toBe(400);
      expect((await share({ timestamp: '2020-01-01T00:00:00.000Z' })).status).toBe(400);
      expect((await share({ hip: 'IN0000000000' })).status).toBe(404);
      expect((await share({ counter: 'NOPE' })).status).toBe(400);
      expect(await ctx.prisma.scanShareRequest.count()).toBe(0);
    });

    it('registers a new patient automatically and replies with a token', async () => {
      const requestId = randomUUID();
      expect((await share({ requestId })).status).toBe(200);
      await shares.idle();
      const [entry] = await queue();
      expect(entry).toMatchObject({ status: 'REGISTERED', newPatient: true, tokenNumber: 1, ackStatus: 'SENT', counterCode: 'OPD1' });
      expect(entry.patient.uhid).toMatch(/^UH\d{7}$/);
      expect(onShares().at(-1)!.body).toEqual({
        acknowledgement: { status: 'SUCCESS', abhaAddress: 'ravi.k@sbx', profile: { context: 'OPD1', tokenNumber: '1', expiry: 3600 } },
        response: { requestId },
      });
      const link = await ctx.prisma.patientAbha.findUniqueOrThrow({ where: { patientId: entry.patient.id } });
      expect(link.status).toBe('SELF_SHARED'); // shared, not verified
      expect(JSON.stringify(await ctx.prisma.abdmLog.findMany())).not.toContain('9111100000');

      // Duplicate delivery of the same callback changes nothing.
      const sent = onShares().length;
      expect((await share({ requestId })).status).toBe(200);
      await shares.idle();
      expect(await ctx.prisma.scanShareRequest.count()).toBe(1);
      expect(onShares().length).toBe(sent);
    });

    it('keeps one queue entry on a repeat scan, and makes a new one at another counter', async () => {
      await share();
      await shares.idle();
      expect((await queue()).length).toBe(1);
      expect(onShares().at(-1)!.body.acknowledgement.profile.tokenNumber).toBe('1');

      await share({ counter: 'OPD2' });
      await shares.idle();
      const items = await queue();
      expect(items).toHaveLength(2);
      expect(new Set(items.map((i) => i.patient.id)).size).toBe(1);
      expect(await ctx.prisma.patient.count({ where: { fullName: 'Ravi Kumar Synthetic' } })).toBe(1);
    });

    it('updates the ABHA address of a returning patient instead of creating another', async () => {
      await share({ patient: { abhaAddress: 'ravi.new@sbx' } });
      await shares.idle();
      expect(await ctx.prisma.patient.count({ where: { fullName: 'Ravi Kumar Synthetic' } })).toBe(1);
      const patientId = (await queue())[0].patient.id;
      const abha = (await get(`/api/v1/abdm/patients/${patientId}`, reception)).body;
      expect(abha.addresses.find((a: { preferred: boolean }) => a.preferred).abhaAddress).toBe('ravi.new@sbx');
    });

    it('holds an uncertain match for one staff choice', async () => {
      const existing = await register({ fullName: 'Meera Synthetic', phone: '+919222200000', dateOfBirth: '1988-02-02' });
      await share({ patient: { name: 'Meera Synthetic', abhaNumber: null, abhaAddress: 'meera.s@sbx', gender: 'F', dayOfBirth: '2', monthOfBirth: '2', yearOfBirth: '1988', phoneNumber: '9222200000' } });
      await shares.idle();
      const entry = (await queue()).find((e) => e.profile.abhaAddress === 'meera.s@sbx')!;
      expect(entry).toMatchObject({ status: 'NEEDS_REVIEW', ackStatus: 'SENT', patient: null });
      const detail = (await get(`/api/v1/abdm/scan-share/requests/${entry.id}`, reception)).body;
      expect(detail.candidates.map((c: { id: string }) => c.id)).toEqual([existing.body.id]);
      expect((await get(`/api/v1/abdm/scan-share/requests/${entry.id}`, otherReception)).status).toBe(404);

      const done = await post(`/api/v1/abdm/scan-share/requests/${entry.id}/resolve`, reception, { patientId: existing.body.id });
      expect(done.body).toMatchObject({ status: 'REGISTERED', newPatient: false });
      expect(done.body.history.map((h: { event: string }) => h.event)).toEqual(['needs-review', 'staff-matched-existing']);
    });

    it('records a year-only birth date as estimated', async () => {
      await share({ patient: { name: 'Year Only', abhaNumber: null, abhaAddress: 'year.only@sbx', dayOfBirth: null, monthOfBirth: null, yearOfBirth: '1975', phoneNumber: '9333300000' } });
      await shares.idle();
      const p = await ctx.prisma.patient.findFirstOrThrow({ where: { fullName: 'Year Only' } });
      expect(p.dobEstimated).toBe(true);
      expect(p.dateOfBirth.toISOString().slice(0, 10)).toBe('1975-01-01');
    });

    it('shows a failed reply, allows a retry, and refuses expired requests', async () => {
      networkFault = 'network';
      await share({ patient: { name: 'Offline Case', abhaNumber: null, abhaAddress: 'offline@sbx', phoneNumber: null } });
      await shares.idle();
      networkFault = 'none';
      const entry = (await queue()).find((e) => e.profile.abhaAddress === 'offline@sbx')!;
      expect(entry).toMatchObject({ ackStatus: 'FAILED', status: 'NEEDS_REVIEW' });
      const retried = await post(`/api/v1/abdm/scan-share/requests/${entry.id}/retry-ack`, reception);
      expect(retried.body.ackStatus).toBe('SENT');

      later(61 * 60_000);
      reception = (await tokensFor(ctx, 'receptionist@abha-one.test', STRONG_PW, 'abha-one')).accessToken;
      const expired = await post(`/api/v1/abdm/scan-share/requests/${entry.id}/resolve`, reception);
      expect(expired.status).toBe(410);
      expect(expired.body.code).toBe('SHARE_EXPIRED');
    });
  });
});
