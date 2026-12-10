/**
 * ABDM M1 against the SIMULATED ABDM transport. These tests prove our behaviour and the request format we send;
 * they do not prove anything about the real ABDM sandbox.
 */
import { randomUUID } from 'node:crypto';
import { ABDM_FETCH, type AbdmFetch } from '../src/abdm/client/abdm-client';
import { MOCK_ABHA, MOCK_OTP, createMockAbdm } from '../src/abdm/client/mock-transport';
import { ScanShareService } from '../src/abdm/scan-share.service';
import { JobsService } from '../src/jobs/jobs.service';
import { STRONG_PW, SUPER, TestCtx, bearer, bootstrap, tokensFor } from './helpers';

const mock = createMockAbdm();
let networkFault: 'none' | 'network' | 'timeout' = 'none';
const transport: AbdmFetch = (url, init) => {
  if (networkFault === 'network') return Promise.reject(new TypeError('fetch failed'));
  if (networkFault === 'timeout') return Promise.reject(Object.assign(new Error('aborted'), { name: 'TimeoutError' }));
  return mock.fetch(url, init);
};

const CONSENT = {
  termsAccepted: true, aadhaarSharing: true, recordLinking: true, recordSharing: true, anonymisedUse: true, workerConfirmed: true, beneficiaryConfirmed: true,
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
      for (const bad of ['12345', '1234123412345', '12341234123a', 'abcdefghijkl', '1234-1234-123', '1234 1234 1234']) {
        const r = await start(bad);
        expect(r.status).toBe(400);
        expect(JSON.stringify(r.body)).toContain('Aadhaar Number is not valid');
      }
      expect((await start('111122223333', { ...CONSENT, recordSharing: false })).status).toBe(400);
      // CRT_ABHA_102: the terms and conditions must be agreed too, not only the declarations.
      expect((await start('111122223333', { ...CONSENT, termsAccepted: false })).status).toBe(400);
      const { termsAccepted: _omit, ...withoutTerms } = CONSENT;
      expect((await start('111122223333', withoutTerms)).status).toBe(400);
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
      // CRT_ABHA_102: the agreement is recorded against the session, with who confirmed it and when.
      const stored = await ctx.prisma.abhaSession.findUniqueOrThrow({ where: { id: s.body.id } });
      expect(stored.consent).toMatchObject({ code: 'abha-enrollment', version: '1.4', termsAccepted: true, aadhaarSharing: true, workerConfirmed: true, beneficiaryConfirmed: true });
      expect((stored.consent as { agreedAt?: string }).agreedAt).toEqual(expect.any(String));
      expect((stored.consent as { confirmedByUserId?: string }).confirmedByUserId).toEqual(expect.any(String));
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

    it('needs no second OTP for the Aadhaar mobile', async () => {
      const s = await start('565656565656');
      const before = mock.calls.length;
      const done = await post(`/api/v1/abdm/enrol/${s.body.id}/verify`, reception, { otp: MOCK_OTP, mobile: '9000012345' });
      expect(done.body).toMatchObject({ mobileVerificationRequired: false, pendingMobile: null });
      const audit = await ctx.prisma.auditLog.findFirstOrThrow({ where: { action: 'abha.enrol.complete', resourceId: s.body.id } });
      expect(audit.metadata).toMatchObject({ mobileMatch: 'exact' });
      expect(mock.calls.slice(before).filter((c) => c.url.endsWith('/enrollment/request/otp'))).toHaveLength(0);
    });

    it('requires an OTP for a different communication mobile before anything else', async () => {
      const s = await start('676767676767');
      const id = s.body.id;
      const done = await post(`/api/v1/abdm/enrol/${id}/verify`, reception, { otp: MOCK_OTP, mobile: '9888800000' });
      expect(done.body).toMatchObject({ status: 'VERIFIED', mobileVerificationRequired: true, pendingMobile: '9888800000' });

      const patient = await register({ fullName: 'Mobile Pending', phone: '+919888800000' });
      for (const blocked of [
        await get(`/api/v1/abdm/enrol/${id}/address-suggestions`, reception),
        await post(`/api/v1/abdm/enrol/${id}/address`, reception, { abhaAddress: 'asha.new91' }),
        await get(`/api/v1/abdm/sessions/${id}/card`, reception),
        await post(`/api/v1/abdm/patients/${patient.body.id}/link`, reception, { sessionId: id }),
      ]) {
        expect(blocked.status).toBe(409);
        expect(blocked.body.code).toBe('MOBILE_NOT_VERIFIED');
      }

      const send = () => post(`/api/v1/abdm/enrol/${id}/mobile/otp`, reception, { mobile: '9888800000' });
      const confirm = (otp: string, mobile = '9888800000') => post(`/api/v1/abdm/enrol/${id}/mobile/verify`, reception, { otp, mobile });
      expect((await confirm(MOCK_OTP)).status).toBe(400); // nothing sent yet
      expect((await send()).body.resendsLeft).toBe(2);
      const request = mock.calls.filter((c) => c.url.endsWith('/enrollment/request/otp')).at(-1)!;
      expect(request.body.scope).toEqual(['abha-enrol', 'mobile-verify']);
      expect(mock.decrypt(request.body.loginId)).toBe('9888800000');

      expect((await send()).body.code).toBe('OTP_RESEND_TOO_SOON');
      later(61_000);
      expect((await send()).body.resendsLeft).toBe(1);
      later(61_000);
      expect((await send()).body.resendsLeft).toBe(0);
      later(61_000);
      expect((await send()).body.message).toBe('Maximum OTP resend attempts reached. Please try again after 30 mins');

      reception = (await tokensFor(ctx, 'receptionist@abha-one.test', STRONG_PW, 'abha-one')).accessToken;
      expect((await confirm(MOCK_OTP, '9777700000')).status).toBe(400); // not the number it was sent to
      expect((await confirm('111111')).body.code).toBe('ABDM_OTP_INVALID');
      expect((await get(`/api/v1/abdm/sessions/${id}`, reception)).body.mobileVerificationRequired).toBe(true);
      const verified = await confirm(MOCK_OTP);
      expect(verified.body).toMatchObject({ mobileVerificationRequired: false });
      expect(verified.body.profile.mobile).toBe('9888800000');
      expect((await get(`/api/v1/abdm/enrol/${id}/address-suggestions`, reception)).status).toBe(200);
      const row = await ctx.prisma.abhaSession.findUniqueOrThrow({ where: { id } });
      expect(row.mobileEnc).toBeNull();
    });

    it('suggests and creates an ABHA address', async () => {
      const s = await start('444455556666');
      await post(`/api/v1/abdm/enrol/${s.body.id}/verify`, reception, { otp: MOCK_OTP, mobile: '9000012345' });
      expect((await get(`/api/v1/abdm/enrol/${s.body.id}/address-suggestions`, reception)).body.suggestions).toHaveLength(3);
      expect((await post(`/api/v1/abdm/enrol/${s.body.id}/address`, reception, { abhaAddress: '.bad' })).status).toBe(400);
      const taken = await post(`/api/v1/abdm/enrol/${s.body.id}/address`, reception, { abhaAddress: 'taken.name' });
      expect(taken.status).toBe(409);
      expect(taken.body).toMatchObject({ code: 'ABHA_ADDRESS_EXISTS', message: 'ABHA address already exists.' });
      const ok = await post(`/api/v1/abdm/enrol/${s.body.id}/address`, reception, { abhaAddress: 'asha.new91' });
      expect(ok.body.profile.abhaAddress).toBe('asha.new91@sbx');
    });
  });

  describe('Creating an ABHA by face authentication', () => {
    const initCalls = () => mock.calls.filter((c) => c.url.endsWith('/enrol/auth/init'));
    const startFace = (consent: object = CONSENT, aadhaar = '444455556666') => post('/api/v1/abdm/enrol/face', reception, { facilityId: f1, aadhaar, consent });

    it('refuses an invalid or blank Aadhaar number before any QR code (CRT_ABHA_102_FA)', async () => {
      const before = initCalls().length;
      for (const bad of ['', '12345', '1234123412345', '12341234123a', '1234-1234-123']) {
        const r = await startFace(CONSENT, bad);
        expect(r.status).toBe(400);
        expect(JSON.stringify(r.body)).toContain('Aadhaar Number is not valid');
      }
      expect((await post('/api/v1/abdm/enrol/face', reception, { facilityId: f1, consent: CONSENT })).status).toBe(400);
      expect(initCalls()).toHaveLength(before);
    });

    it('shows the QR code only after consent, polls the status, and creates the ABHA from the face authentication', async () => {
      // No QR code, and no call to ABDM, until the terms, every declaration and both confirmations are in (CRT_ABHA_103_FA).
      const before = initCalls().length;
      expect((await startFace({ ...CONSENT, beneficiaryConfirmed: false })).status).toBe(400);
      expect((await startFace({ ...CONSENT, termsAccepted: false })).status).toBe(400);
      expect(initCalls()).toHaveLength(before);

      const s = await startFace();
      expect(s.status).toBe(201);
      expect(s.body).toMatchObject({ method: 'FACE_AUTH', purpose: 'ENROL', status: 'PENDING' });
      expect(initCalls().at(-1)!.body).toEqual({ scope: ['abha-enrol', 'face-auth'] });
      // The QR code carries the patient health record app address and the transaction id, as published.
      expect(s.body.faceAuthQrUrl).toBe(`https://phrsbx.abdm.gov.in/face-auth?txnId=${s.body.transactionReference}`);

      const url = `/api/v1/abdm/enrol/${s.body.id}`;
      expect((await get(`${url}/face/status`, reception)).body.status).toBe('PENDING');
      const done = await get(`${url}/face/status`, reception);
      expect(done.body.status).toBe('COMPLETE');
      const poll = mock.calls.filter((c) => c.url.endsWith('/enrol/capturePID')).at(-1)!;
      expect(poll.body).toEqual({ scope: ['abha-enrol', 'face-verify'], txnId: s.body.transactionReference });

      expect((await post(`${url}/face/complete`, reception, { aadhaar: '12345', mobile: '9000012345' })).status).toBe(400);
      const created = await post(`${url}/face/complete`, reception, { aadhaar: '444455556666', mobile: '9000012345' });
      expect(created.status).toBe(200);
      expect(created.body).toMatchObject({ status: 'VERIFIED', isNew: true });
      expect(created.body.profile.abhaNumber).toBe('91-4444-5555-6666');
      const call = mock.calls.filter((c) => c.url.endsWith('/enrol/byAadhaar')).at(-1)!;
      expect(call.body.authData).toMatchObject({ authMethods: ['face_auth'], face: { txnId: s.body.transactionReference, mobile: '9000012345' } });
      expect(mock.decrypt(call.body.authData.face.aadhaar)).toBe('444455556666');
      expect(call.body.consent).toEqual({ code: 'abha-enrollment', version: '1.4' });
      // The communication mobile is always verified by OTP in this route, even when it could be the Aadhaar-linked one.
      expect(created.body).toMatchObject({ mobileVerificationRequired: true, pendingMobile: '9000012345' });
      expect(created.body.faceAuthQrUrl).toBeNull();

      const otp = await post(`${url}/mobile/otp`, reception, { mobile: '9000012345' });
      expect(otp.status).toBeLessThan(300);
      const verified = await post(`${url}/mobile/verify`, reception, { otp: MOCK_OTP, mobile: '9000012345' });
      expect(verified.status).toBe(200);
      expect((await get(`/api/v1/abdm/sessions/${s.body.id}`, reception)).body.mobileVerificationRequired).toBe(false);
      // The Aadhaar number is not kept anywhere.
      const dump = JSON.stringify(await ctx.prisma.abhaSession.findUniqueOrThrow({ where: { id: s.body.id } })) + JSON.stringify(await ctx.prisma.auditLog.findMany({ where: { resourceId: s.body.id } }));
      expect(dump).not.toContain('444455556666');
    });

    it('stops at a failed face authentication and does not create an ABHA', async () => {
      mock.setFaceOutcome('FAILED');
      try {
        const s = await startFace();
        const url = `/api/v1/abdm/enrol/${s.body.id}`;
        await get(`${url}/face/status`, reception);
        const failed = await get(`${url}/face/status`, reception);
        // CRT_ABHA_109_FA: the PID error code and message as ABDM returned them.
        expect(failed.body).toMatchObject({ status: 'FAILED', message: 'Face authentication failed (PID error 300)', errorCode: '300' });
        // A new QR code can be generated on the same consent and Aadhaar number.
        const again = await startFace();
        expect(again.status).toBe(201);
        expect(again.body.id).not.toBe(s.body.id);
        const refused = await post(`${url}/face/complete`, reception, { aadhaar: '444455556666', mobile: '9000012345' });
        expect(refused.status).toBeGreaterThanOrEqual(400);
        // The session is closed (failed, or expired when ABDM no longer knows the transaction); nothing was created.
        expect(['FAILED', 'EXPIRED']).toContain((await get(`/api/v1/abdm/sessions/${s.body.id}`, reception)).body.status);
        expect(await ctx.prisma.patientAbha.count({ where: { abhaNumberHash: { not: null }, sessionId: s.body.id } })).toBe(0);
      } finally {
        mock.setFaceOutcome('COMPLETE');
      }
    });

    it('is reachable only for a face authentication session and only by its own staff', async () => {
      const otpSession = await post('/api/v1/abdm/enrol/otp', reception, { facilityId: f1, aadhaar: '111122223333', consent: CONSENT });
      expect((await get(`/api/v1/abdm/enrol/${otpSession.body.id}/face/status`, reception)).status).toBe(404);
      const s = await startFace();
      expect((await get(`/api/v1/abdm/enrol/${s.body.id}/face/status`, otherReception)).status).toBeGreaterThanOrEqual(400);
    });
  });

  describe('ABHA QR code', () => {
    it('shows the QR image as ABDM returns it, with the user token, and not after an ABHA address login', async () => {
      const ok = await verify();
      const qr = await get(`/api/v1/abdm/sessions/${ok.body.id}/qr`, reception);
      expect(qr.status).toBe(200);
      expect(qr.body).toMatchObject({ contentType: 'image/png', base64: expect.any(String) });
      const call = mock.calls.filter((c) => c.url.endsWith('/profile/account/qrCode')).at(-1)!;
      expect(call.method).toBe('GET');
      expect(call.headers['X-token']).toMatch(/^Bearer mock-user-/);
      expect(await ctx.prisma.auditLog.count({ where: { action: 'abha.qr.view', resourceId: ok.body.id } })).toBe(1);

      const viaAddress = await verify('ADDRESS_MOBILE_OTP', { abhaAddress: 'asha.rao@sbx' });
      expect((await get(`/api/v1/abdm/sessions/${viaAddress.body.id}/qr`, reception)).status).toBe(400);
      // Another hospital's staff or an unverified session cannot ask for it.
      const pending = await post('/api/v1/abdm/verify/otp', reception, { facilityId: f1, method: 'ABHA_OTP', abhaNumber: MOCK_ABHA });
      expect((await get(`/api/v1/abdm/sessions/${pending.body.id}/qr`, reception)).status).toBeGreaterThanOrEqual(400);
    });
  });

  describe('Login by mobile number and the transfer token', () => {
    const calls = (suffix: string) => mock.calls.filter((c) => c.url.endsWith(suffix));

    it('asks for the OTP first, then which ABHA, and exchanges the transfer token for that one', async () => {
      const exchanges = calls('/login/verify/user').length;
      const start = await post('/api/v1/abdm/verify/otp', reception, { facilityId: f1, method: 'MOBILE_NUMBER_OTP', mobile: '9000012345' });
      expect(start.status).toBe(201);
      const sent = calls('/profile/login/request/otp').at(-1)!;
      expect(sent.body).toMatchObject({ scope: ['abha-login', 'mobile-verify'], loginHint: 'mobile', otpSystem: 'abdm' });
      expect(mock.decrypt(sent.body.loginId)).toBe('9000012345');

      const verified = await post(`/api/v1/abdm/verify/${start.body.id}/confirm`, reception, { otp: MOCK_OTP });
      // The OTP is right but nothing is verified yet: the person must pick an ABHA, and no number is shown in full.
      expect(verified.body).toMatchObject({ status: 'PENDING', accountSelection: true, profile: null });
      expect(verified.body.choices).toHaveLength(2);
      expect(JSON.stringify(verified.body)).not.toContain(MOCK_ABHA);
      expect(JSON.stringify(verified.body)).not.toContain('mock-transfer-');
      expect(calls('/login/verify/user')).toHaveLength(exchanges); // nothing is exchanged before a choice

      const picked = await post(`/api/v1/abdm/verify/${start.body.id}/select`, reception, { index: 1 });
      expect(picked.status).toBe(200);
      expect(picked.body).toMatchObject({ status: 'VERIFIED', method: 'MOBILE_NUMBER_OTP', accountSelection: false });
      const exchange = calls('/login/verify/user').at(-1)!;
      expect(exchange.headers['T-token']).toMatch(/^Bearer mock-transfer-/);
      expect(exchange.body).toEqual({ ABHANumber: '91-1111-2222-4444', txnId: expect.any(String) });
      expect(exchange.headers.ABHANumber).toBe('91-1111-2222-4444');
      // Nothing about the other ABHAs on this mobile, nor the transfer token, is kept.
      const row = await ctx.prisma.abhaSession.findUniqueOrThrow({ where: { id: start.body.id } });
      expect(row.identifierEnc).toBeNull();
      expect(JSON.stringify(row)).not.toContain('mock-transfer-');
    });

    it('refuses a bad mobile, a mobile with no ABHA, a choice outside the list, an early choice and a resend after the OTP', async () => {
      expect((await post('/api/v1/abdm/verify/otp', reception, { facilityId: f1, method: 'MOBILE_NUMBER_OTP', mobile: '12345' })).status).toBe(400);
      expect((await post('/api/v1/abdm/verify/otp', reception, { facilityId: f1, method: 'MOBILE_NUMBER_OTP' })).status).toBe(400);
      const none = await post('/api/v1/abdm/verify/otp', reception, { facilityId: f1, method: 'MOBILE_NUMBER_OTP', mobile: '9000000000' });
      const noneVerified = await post(`/api/v1/abdm/verify/${none.body.id}/confirm`, reception, { otp: MOCK_OTP });
      expect(noneVerified.status).toBe(404);

      const s = await post('/api/v1/abdm/verify/otp', reception, { facilityId: f1, method: 'MOBILE_NUMBER_OTP', mobile: '9000012345' });
      expect((await post(`/api/v1/abdm/verify/${s.body.id}/select`, reception, { index: 0 })).status).toBe(400); // before the OTP
      await post(`/api/v1/abdm/verify/${s.body.id}/confirm`, reception, { otp: MOCK_OTP });
      expect((await post(`/api/v1/abdm/verify/${s.body.id}/select`, reception, { index: 7 })).status).toBe(400);
      expect((await post(`/api/v1/abdm/verify/${s.body.id}/resend`, reception, {})).status).toBe(400);
      expect((await post(`/api/v1/abdm/verify/${s.body.id}/select`, reception, { index: 0 })).body.status).toBe('VERIFIED');
    });

    it('exchanges the transfer token of an ABHA number login by mobile OTP, and keeps a token that was already final', async () => {
      // No refreshToken in the verification: a transfer token, exchanged for the ABHA that was asked about.
      const before = calls('/login/verify/user').length;
      const normal = await verify('ABHA_OTP', { abhaNumber: MOCK_ABHA });
      expect(normal.body.status).toBe('VERIFIED');
      expect(calls('/login/verify/user')).toHaveLength(before + 1);
      expect(calls('/login/verify/user').at(-1)!.body.ABHANumber).toBe(MOCK_ABHA);
      // The profile was fetched with the exchanged user token, which only the exchange could have issued.
      expect(normal.body.profile).toMatchObject({ abhaNumber: MOCK_ABHA });

      // A token that is already final and carries no refresh token: ABDM refuses the exchange, the login still succeeds.
      const final = await verify('ABHA_OTP', { abhaNumber: '91-2222-3333-5151' });
      expect(final.body.status).toBe('VERIFIED');
      expect(calls('/login/verify/user').at(-1)!.body.ABHANumber).toBe('91-2222-3333-5151');

      // The Aadhaar OTP routes return a refresh token: no exchange is made.
      const count = calls('/login/verify/user').length;
      expect((await verify('AADHAAR_OTP', { abhaNumber: MOCK_ABHA })).body.status).toBe('VERIFIED');
      expect(calls('/login/verify/user')).toHaveLength(count);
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

    it('offers an existing record only when the gender does not differ (CRT_ABHA_116)', async () => {
      // Same name, date of birth and mobile as the ABHA profile (Asha, F, 1991-07-05, 9000012345), but recorded as male.
      const other = await register({ fullName: 'Asha Simulated Rao', phone: '+919000012345', gender: 'MALE' });
      expect(other.status).toBe(201);
      const session = (await verify()).body;
      const ids = session.candidates.map((c: { id: string }) => c.id);
      // A critical field differs, so it is not the same beneficiary. The next test shows a female record is offered.
      expect(ids).not.toContain(other.body.id);
      expect(session.existingPatient).toBeNull();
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

    it('leaves a usable ABHA when the communication mobile OTP is never completed', async () => {
      const s = await post('/api/v1/abdm/enrol/otp', reception, { facilityId: f1, aadhaar: '787878787878', consent: CONSENT });
      const created = await post(`/api/v1/abdm/enrol/${s.body.id}/verify`, reception, { otp: MOCK_OTP, mobile: '9888811111' });
      expect(created.body.mobileVerificationRequired).toBe(true);
      const abhaNumber = created.body.profile.abhaNumber as string;
      expect(abhaNumber).toBe('91-7878-7878-7878');

      // Later: the same ABHA is verified as an existing one and linked, with no new enrolment.
      const v = await verify('ABHA_OTP', { abhaNumber });
      expect(v.body).toMatchObject({ status: 'VERIFIED', mobileVerificationRequired: false });
      await ctx.prisma.patientAbhaAddress.updateMany({ where: { unlinkedAt: null }, data: { unlinkedAt: ctx.clock.current } });
      const patient = await register({ fullName: 'Asha Simulated Rao', phone: '+919888811111' });
      const linked = await post(`/api/v1/abdm/patients/${patient.body.id}/link`, reception, { sessionId: v.body.id });
      expect(linked.status).toBe(200);
      expect(linked.body).toMatchObject({ status: 'VERIFIED', abhaNumber });
    });
  });

  describe('Updating the mobile on an ABHA', () => {
    const otp = (id: string, mobile = '9777700000') => post(`/api/v1/abdm/sessions/${id}/mobile-update/otp`, reception, { mobile });
    const confirm = (id: string, code: string, mobile = '9777700000') =>
      post(`/api/v1/abdm/sessions/${id}/mobile-update/verify`, reception, { otp: code, mobile });

    it('sends the published calls with the login X-token and shows the mobile the ABHA now holds', async () => {
      const s = (await verify()).body;
      expect(s.canUpdateMobile).toBe(true);
      expect(s.profile.mobileShown).toBe('9000012345');
      expect((await confirm(s.id, MOCK_OTP)).status).toBe(400); // nothing sent yet

      const sent = await otp(s.id);
      expect(sent.status).toBe(200);
      expect(sent.body.message).toContain('0000');
      const request = mock.calls.filter((c) => c.url.endsWith('/profile/account/request/otp')).at(-1)!;
      expect(request.body).toMatchObject({ scope: ['abha-profile', 'mobile-verify'], loginHint: 'mobile', otpSystem: 'abdm' });
      expect(mock.decrypt(request.body.loginId)).toBe('9777700000');
      expect(request.headers['X-token']).toMatch(/^Bearer mock-user-/);
      expect((await otp(s.id)).body.code).toBe('OTP_RESEND_TOO_SOON');

      expect((await confirm(s.id, MOCK_OTP, '9666600000')).status).toBe(400); // not the number it was sent to
      expect((await confirm(s.id, '111111')).body.code).toBe('ABDM_OTP_INVALID');
      const done = await confirm(s.id, MOCK_OTP);
      expect(done.status).toBe(200);
      expect(done.body.mobileUpdate).toMatchObject({ confirmedOnProfile: true, message: 'Mobile Number linked successfully' });
      expect(done.body.profile).toMatchObject({ mobile: '9777700000', mobileShown: '9777700000' });
      const verifyCall = mock.calls.filter((c) => c.url.endsWith('/profile/account/verify')).at(-1)!;
      expect(verifyCall.body.scope).toEqual(['abha-profile', 'mobile-verify']);
      expect(await ctx.prisma.auditLog.count({ where: { action: 'abha.mobile-update.done', resourceId: s.id } })).toBe(1);
      const row = await ctx.prisma.abhaSession.findUniqueOrThrow({ where: { id: s.id } });
      expect(row.mobileEnc).toBeNull();
    });

    it('is not offered after an ABHA address login, or once the ABHA login has expired', async () => {
      const a = await post('/api/v1/abdm/verify/otp', reception, { facilityId: f1, method: 'ADDRESS_MOBILE_OTP', abhaAddress: 'asha.rao@sbx' });
      const done = (await post(`/api/v1/abdm/verify/${a.body.id}/confirm`, reception, { otp: MOCK_OTP })).body;
      expect(done.canUpdateMobile).toBe(false);
      expect((await otp(done.id)).status).toBe(400);

      const s = (await verify()).body;
      later(31 * 60_000);
      reception = (await tokensFor(ctx, 'receptionist@abha-one.test', STRONG_PW, 'abha-one')).accessToken;
      expect((await get(`/api/v1/abdm/sessions/${s.id}`, reception)).body.canUpdateMobile).toBe(false);
      expect((await otp(s.id)).status).toBe(410);
    });

    it('keeps the enrolment mobile OTP and the update OTP apart', async () => {
      const s = await post('/api/v1/abdm/enrol/otp', reception, { facilityId: f1, aadhaar: '898989898989', consent: CONSENT });
      const created = (await post(`/api/v1/abdm/enrol/${s.body.id}/verify`, reception, { otp: MOCK_OTP, mobile: '9777700000' })).body;
      expect(created).toMatchObject({ mobileVerificationRequired: true, canUpdateMobile: false });
      expect((await otp(created.id)).body.code).toBe('MOBILE_NOT_VERIFIED');
      await post(`/api/v1/abdm/enrol/${created.id}/mobile/otp`, reception, { mobile: '9777700000' });
      expect((await confirm(created.id, MOCK_OTP)).status).toBe(409); // still pending, so no update either
      expect((await post(`/api/v1/abdm/enrol/${created.id}/mobile/verify`, reception, { otp: MOCK_OTP, mobile: '9777700000' })).status).toBe(200);
      expect((await get(`/api/v1/abdm/sessions/${created.id}`, reception)).body.canUpdateMobile).toBe(true);
    });
  });

  describe('Login by Aadhaar number', () => {
    const start = (aadhaar: string) => post('/api/v1/abdm/verify/otp', reception, { facilityId: f1, method: 'AADHAAR_NUMBER_OTP', aadhaar });

    it('refuses a bad number without calling ABDM', async () => {
      const before = mock.calls.length;
      expect((await start('12345')).body.details?.[0] ?? (await start('12345')).body.message).toContain('Aadhaar Number is not valid');
      expect(mock.calls.length).toBe(before);
    });

    it('sends the documented request, verifies and stores no Aadhaar number', async () => {
      const s = await start('121212121212');
      expect(s.status).toBe(201);
      const sent = mock.calls.filter((c) => c.url.endsWith('/profile/login/request/otp')).at(-1)!;
      expect(sent.body).toMatchObject({ scope: ['abha-login', 'aadhaar-verify'], loginHint: 'aadhaar', otpSystem: 'aadhaar' });
      expect(mock.decrypt(sent.body.loginId)).toBe('121212121212');
      const wrong = await post(`/api/v1/abdm/verify/${s.body.id}/confirm`, reception, { otp: '111111' });
      expect(wrong.body.code).toBe('ABDM_OTP_INVALID');

      later(61_000);
      expect((await post(`/api/v1/abdm/verify/${s.body.id}/resend`, reception, {})).status).toBe(400);
      expect((await post(`/api/v1/abdm/verify/${s.body.id}/resend`, reception, { aadhaar: '121212121212' })).status).toBe(200);
      const current = (await get(`/api/v1/abdm/sessions/${s.body.id}`, reception)).body;
      expect(current.resendsLeft).toBe(1);

      const done = await post(`/api/v1/abdm/verify/${s.body.id}/confirm`, reception, { otp: MOCK_OTP });
      expect(done.body).toMatchObject({ status: 'VERIFIED', method: 'AADHAAR_NUMBER_OTP' });
      expect(done.body.profile.abhaNumber).toBe('91-1212-1212-1212');
      const row = await ctx.prisma.abhaSession.findUniqueOrThrow({ where: { id: s.body.id } });
      expect(row.identifierEnc).toBeNull();
      expect(JSON.stringify([row, await ctx.prisma.auditLog.findMany(), await ctx.prisma.abdmLog.findMany()])).not.toContain('121212121212');
    });

    it('says when the Aadhaar holds no ABHA', async () => {
      const s = await start('555555555555');
      const none = await post(`/api/v1/abdm/verify/${s.body.id}/confirm`, reception, { otp: MOCK_OTP });
      expect(none.status).toBe(404);
      expect(none.body).toMatchObject({ code: 'ABDM_NOT_FOUND', message: 'No ABHA user registered with this Aadhaar number.' });
    });
  });

  describe('Find ABHA by mobile', () => {
    const search = (mobile: string) => post('/api/v1/abdm/find/search', reception, { facilityId: f1, mobile });

    it('validates the mobile and reports a mobile with no ABHA', async () => {
      const before = mock.calls.length;
      expect((await search('12345')).status).toBe(400);
      expect(mock.calls.length).toBe(before);
      const none = await search('9000000000');
      expect(none.status).toBe(404);
      expect(none.body.message).toContain('We did not find any ABHA number linked to this mobile number');
    });

    it('lists the profiles before any OTP and opens only the chosen one', async () => {
      const sentBefore = mock.calls.filter((c) => c.url.endsWith('/request/otp')).length;
      const found = await search('9000012345');
      expect(found.status).toBe(201);
      expect(found.body.choices.map((c: { abhaNumberMasked: string }) => c.abhaNumberMasked)).toEqual(['xx-xxxx-xxxx-XX33', 'xx-xxxx-xxxx-XX44']);
      expect(found.body.chosenIndex).toBeNull();
      expect(mock.calls.filter((c) => c.url.endsWith('/request/otp')).length).toBe(sentBefore);
      const id = found.body.id;
      expect((await post(`/api/v1/abdm/verify/${id}/confirm`, reception, { otp: MOCK_OTP })).status).toBe(400);
      expect((await post(`/api/v1/abdm/find/${id}/otp`, reception, { index: 9 })).status).toBe(400);

      const chosen = await post(`/api/v1/abdm/find/${id}/otp`, reception, { index: 2 });
      expect(chosen.body.chosenIndex).toBe(2);
      const request = mock.calls.filter((c) => c.url.endsWith('/profile/login/request/otp')).at(-1)!;
      expect(request.body).toMatchObject({ scope: ['abha-login', 'search-abha', 'mobile-verify'], loginHint: 'index', otpSystem: 'abdm' });
      expect(request.body.txnId).toBeTruthy();
      expect(mock.decrypt(request.body.loginId)).toBe('2');
      expect((await post(`/api/v1/abdm/find/${id}/otp`, reception, { index: 1 })).status).toBe(409);

      const done = await post(`/api/v1/abdm/verify/${id}/confirm`, reception, { otp: MOCK_OTP });
      expect(done.body.status).toBe('VERIFIED');
      expect(done.body.profile.abhaNumber).toBe('91-1111-2222-4444');
      expect(mock.calls.filter((c) => c.url.endsWith('/profile/login/verify')).at(-1)!.body.scope).toEqual(['abha-login', 'mobile-verify']);
      expect((await get(`/api/v1/abdm/sessions/${id}`, otherReception)).status).toBe(404);
    });

    it('returns the stored record for comparison when the ABHA is already linked', async () => {
      const found = await search('9000012345');
      await post(`/api/v1/abdm/find/${found.body.id}/otp`, reception, { index: 1 });
      const done = await post(`/api/v1/abdm/verify/${found.body.id}/confirm`, reception, { otp: MOCK_OTP });
      expect(done.body.existingPatient).toMatchObject({ fullName: 'Asha Simulated Rao', dateOfBirth: '1991-07-05', gender: 'FEMALE' });
      expect(done.body.existingPatient.phone).toBeTruthy();
    });
  });

  describe('Background jobs', () => {
    it('retries a failing job with backoff, then gives up, keeping only the error class', async () => {
      const jobs = ctx.app.get(JobsService);
      let runs = 0;
      jobs.register('test.fail', async () => {
        runs++;
        throw new TypeError('secret detail 9111100000');
      });
      await jobs.enqueue('test.fail', { id: 'x' }, { maxAttempts: 2 });
      await jobs.idle();
      expect(runs).toBe(1);
      await jobs.idle();
      expect(runs).toBe(1); // not due yet
      later(6_000);
      await jobs.idle();
      expect(runs).toBe(2);
      const row = await ctx.prisma.job.findFirstOrThrow({ where: { type: 'test.fail' } });
      expect(row).toMatchObject({ status: 'FAILED', attempts: 2, lastError: 'TypeError' });
    });

    it('runs each job once even when drains overlap', async () => {
      const jobs = ctx.app.get(JobsService);
      const seen: string[] = [];
      jobs.register('test.once', async ({ id }) => void seen.push(id));
      for (const id of ['a', 'b', 'c']) await jobs.enqueue('test.once', { id });
      await Promise.all([jobs.idle(), jobs.idle(), jobs.idle()]);
      expect(seen.sort()).toEqual(['a', 'b', 'c']);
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
      expect(cfg.body.qrUnavailableReason).toBeNull();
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
