import { randomUUID } from 'node:crypto';
import { ABDM_MOCK, type MockAbdm } from '../src/abdm/client/mock-transport';
import { FieldCrypto } from '../src/abdm/crypto';
import { HipLinkingService } from '../src/abdm/hip/linking.service';
import { OTP_SENDER, type SimulatedOtpSender } from '../src/abdm/hip/otp-sender';
import { STRONG_PW, SUPER, TestCtx, bearer, bootstrap, tokensFor } from './helpers';

// Clock frozen at Wed 2030-05-15 07:30 IST (02:00 UTC). ABDM's side is played by the test (requests) and the simulator (answers).
const BASE_SLOT = Date.parse('2030-05-15T03:30:00.000Z');
const slotIso = (i: number) => new Date(BASE_SLOT + i * 15 * 60_000).toISOString();
const HIP = 'IN2910000088';

describe('M2 step 10: discovery and user-initiated linking (e2e, simulator)', () => {
  let ctx: TestCtx;
  let linking: HipLinkingService;
  let mock: MockAbdm;
  let sms: SimulatedOtpSender;
  let admin: string;
  let f1: string;
  const tok: Record<string, string> = {};
  const id: Record<string, string> = {};
  let slot = 0;
  let phone = 9820000000;

  const call = (method: 'get' | 'post' | 'put', path: string, token: string, body?: object) => {
    const r = ctx.http()[method](path).set(bearer(token));
    return body === undefined ? r : r.send(body);
  };
  const contexts = async (patient: string) => (await call('get', `/api/v1/patients/${patient}/care-contexts`, tok.doc).expect(200)).body.items as any[];
  /** A request from ABDM to our bridge. */
  const fromAbdm = (route: string, body: object, headers: Record<string, string> = {}) => {
    const requestId = randomUUID();
    let r = ctx.http().post(`/api/v3/${route}`).set('Authorization', 'Bearer hiecm').set('REQUEST-ID', requestId).set('X-HIP-ID', HIP).set('TIMESTAMP', ctx.clock.current.toISOString());
    for (const [k, v] of Object.entries(headers)) r = r.set(k, v);
    return { requestId, res: r.send(body) };
  };
  /** Our answer to the request with this REQUEST-ID. */
  const answerTo = (requestId: string) => mock.calls.find((c) => c.body?.response?.requestId === requestId);

  async function staff(key: string, role: string) {
    const email = `${key}@chi-hospital.test`;
    const r = await call('post', '/api/v1/users', admin, { email, fullName: `Staff ${key}`, password: STRONG_PW, role, facilityIds: [f1] });
    expect(r.status).toBe(201);
    id[key] = r.body.id;
    tok[key] = (await tokensFor(ctx, email, STRONG_PW, 'chi-hospital')).accessToken;
  }
  async function patient(fullName: string, opts: { mobile?: string; year?: number; gender?: string } = {}) {
    const mobile = opts.mobile ?? String(phone++);
    const p = await call('post', '/api/v1/patients', tok.rec, { fullName, dateOfBirth: `${opts.year ?? 1990}-03-10`, gender: opts.gender ?? 'FEMALE', phone: `+91${mobile}`, facilityId: f1, ...(opts.mobile ? { confirmDuplicate: true } : {}) });
    expect(p.status).toBe(201);
    return { id: p.body.id as string, uhid: p.body.uhid as string, mobile };
  }
  async function visit(p: string) {
    const a = await call('post', '/api/v1/appointments', tok.rec, { patientId: p, doctorId: id.doc, facilityId: f1, startsAt: slotIso(slot++) });
    await call('post', `/api/v1/appointments/${a.body.id}/check-in`, tok.rec, {}).expect(200);
    const enc = (await call('post', '/api/v1/encounters', tok.doc, { appointmentId: a.body.id }).expect(201)).body.id;
    await call('post', `/api/v1/encounters/${enc}/diagnoses`, tok.doc, { description: 'Asthma', type: 'PRIMARY' }).expect(201);
    await call('post', `/api/v1/encounters/${enc}/prescriptions`, tok.doc, { items: [{ medicineName: 'Salbutamol inhaler', dose: '2 puffs', frequency: 'SOS', durationDays: 30, quantity: 1 }] }).expect(201);
    await call('post', `/api/v1/encounters/${enc}/complete`, tok.doc, {}).expect(200);
    await linking.idle();
  }
  const discover = async (address: string, p: { name: string; mobile: string; gender?: string; year?: number }, extra: object = {}) => {
    const transactionId = randomUUID();
    const { requestId, res } = fromAbdm('hip/patient/care-context/discover', {
      transactionId,
      patient: { id: address, name: p.name, gender: p.gender ?? 'F', yearOfBirth: p.year ?? 1990, verifiedIdentifiers: [{ type: 'MOBILE', value: `+91-${p.mobile}` }], unverifiedIdentifiers: [], ...extra },
    });
    await res.expect(202);
    await linking.idle();
    return { transactionId, requestId, answer: answerTo(requestId)! };
  };
  const init = async (transactionId: string, address: string, refs: string[]) => {
    const { requestId, res } = fromAbdm('hip/link/care-context/init', {
      transactionId, abhaAddress: address, patient: [{ referenceNumber: 'x', careContexts: refs.map((referenceNumber) => ({ referenceNumber })), hiType: 'Prescription', count: refs.length }],
    });
    await res.expect(202);
    await linking.idle();
    return answerTo(requestId)!;
  };
  const confirm = async (linkRefNumber: string, token: string) => {
    const { requestId, res } = fromAbdm('hip/link/care-context/confirm', { confirmation: { linkRefNumber, token } });
    await res.expect(202);
    await linking.idle();
    return answerTo(requestId)!;
  };
  const lastOtp = (mobile: string) => sms.sent.filter((m) => m.to === mobile).at(-1)?.message.match(/^(\d{6}) /)?.[1];

  beforeAll(async () => {
    ctx = await bootstrap();
    linking = ctx.app.get(HipLinkingService);
    mock = ctx.app.get(ABDM_MOCK);
    sms = ctx.app.get(OTP_SENDER);
    const superToken = (await tokensFor(ctx, SUPER.email, SUPER.password)).accessToken;
    await call('post', '/api/v1/tenants', superToken, { name: 'chi-hospital', code: 'chi-hospital', admin: { email: 'admin@chi-hospital.test', fullName: 'Admin', password: STRONG_PW } }).expect(201);
    admin = (await tokensFor(ctx, 'admin@chi-hospital.test', STRONG_PW, 'chi-hospital')).accessToken;
    f1 = (await call('post', '/api/v1/facilities', admin, { name: 'Chi Main', code: 'MAIN' })).body.id;
    await call('put', `/api/v1/abdm/facilities/${f1}`, superToken, { hipId: HIP }).expect(200);
    for (const [k, r] of [['doc', 'DOCTOR'], ['rec', 'RECEPTIONIST']] as const) await staff(k, r);
    await call('put', `/api/v1/doctors/${id.doc}/schedules`, admin, { facilityId: f1, entries: [{ dayOfWeek: 3, start: '09:00', end: '17:00', slotMinutes: 15 }] }).expect(200);
  });

  afterAll(async () => {
    await ctx.app.close();
  });

  it('USER_INIT_LINK_603/604/605/606: finds the patient, links the chosen visits with an OTP this HIP sends', async () => {
    const p = await patient('Meena Kumari');
    await visit(p.id);
    await visit(p.id);
    const [second, first] = await contexts(p.id);

    // Discover: matched on the verified mobile, narrowed by name, gender and year of birth (1993 is within five years).
    const d = await discover('meena.k@sbx', { name: 'MEENA KUMARI', mobile: p.mobile, year: 1993 });
    expect(d.answer.headers).toMatchObject({ 'X-HIU-ID': HIP, 'X-CM-ID': 'sbx' });
    expect(d.answer.body).toMatchObject({ transactionId: d.transactionId, matchedBy: ['MOBILE'], response: { requestId: d.requestId } });
    const offered = d.answer.body.patient.flatMap((g: any) => g.careContexts.map((c: any) => c.referenceNumber));
    expect([...new Set(offered)].sort()).toEqual([first.referenceNumber, second.referenceNumber].sort());
    expect(d.answer.body.patient.every((g: any) => g.referenceNumber === p.uhid && g.count === g.careContexts.length)).toBe(true);
    expect(JSON.stringify(d.answer.body)).not.toMatch(/Asthma|Salbutamol/);

    // Init for one visit: we send the OTP ourselves and tell ABDM how.
    const i = await init(d.transactionId, 'meena.k@sbx', [first.referenceNumber]);
    expect(i.body).toMatchObject({ transactionId: d.transactionId, link: { authenticationType: 'DIRECT', meta: { communicationMedium: 'MOBILE', communicationHint: 'OTP' } } });
    const linkRef = i.body.link.referenceNumber as string;
    const otp = lastOtp(p.mobile)!;
    expect(otp).toMatch(/^\d{6}$/);
    expect((await contexts(p.id)).find((c) => c.id === first.id).linkStatus).toBe('PENDING_VERIFICATION');

    // A wrong OTP: an error, nothing linked, the patient can retry.
    const wrong = await confirm(linkRef, otp === '000000' ? '111111' : '000000');
    expect(wrong.body).toEqual({ error: { code: 'HIP-OTP-INVALID', message: 'The OTP is incorrect' }, response: { requestId: expect.any(String) } });
    expect(wrong.body.patient).toBeUndefined();
    expect((await contexts(p.id)).find((c) => c.id === first.id).linkStatus).toBe('PENDING_VERIFICATION');

    const right = await confirm(linkRef, otp);
    expect(right.body.patient.flatMap((g: any) => g.careContexts.map((c: any) => c.referenceNumber))).toEqual([first.referenceNumber, first.referenceNumber]); // only the chosen visit, per HI type
    const now = await contexts(p.id);
    expect(now.find((c) => c.id === first.id).linkStatus).toBe('LINKED');
    expect(now.find((c) => c.id === second.id).linkStatus).toBe('NOT_LINKED');

    // The link cannot be confirmed twice; a later discovery offers only the unlinked visit.
    expect((await confirm(linkRef, otp)).body.error.code).toBe('HIP-UNKNOWN-LINK');
    const again = await discover('meena.k@sbx', { name: 'Meena Kumari', mobile: p.mobile });
    expect([...new Set(again.answer.body.patient.flatMap((g: any) => g.careContexts.map((c: any) => c.referenceNumber)))]).toEqual([second.referenceNumber]);
    // ...and init on an already linked visit is refused with the documented code.
    const late = await init(d.transactionId, 'meena.k@sbx', [first.referenceNumber]);
    expect(late.body.error).toEqual({ code: 'ABDM-1056', message: 'This care contexts has been already linked' });

    // A new record on the patient-linked visit is announced to ABDM with the address they linked with.
    const before = mock.calls.filter((c) => c.url.endsWith('/link/context/notify')).length;
    await ctx.prisma.job.create({ data: { type: 'abdm.context-notify', payload: { careContextId: first.id, hiTypes: 'Prescription' }, maxAttempts: 3, runAt: ctx.clock.current } });
    await linking.idle();
    const note = mock.calls.filter((c) => c.url.endsWith('/link/context/notify'))[before];
    expect(note?.body.notification.patient.id).toBe('meena.k@sbx');
  });

  it('answers with an error, never a guess, when no single patient matches', async () => {
    const a = await patient('Kavya Iyer');
    await visit(a.id);
    const none = await discover('someone@sbx', { name: 'Rohan Das', mobile: a.mobile });
    expect(none.answer.body).toMatchObject({ transactionId: none.transactionId, error: { code: 'HIP-NO-MATCH' } });
    expect(none.answer.body.patient).toBeUndefined();
    const tooOld = await discover('kavya@sbx', { name: 'Kavya Iyer', mobile: a.mobile, year: 1980 });
    expect(tooOld.answer.body.error.code).toBe('HIP-NO-MATCH');
    const male = await discover('kavya@sbx', { name: 'Kavya Iyer', mobile: a.mobile, gender: 'M' });
    expect(male.answer.body.error.code).toBe('HIP-NO-MATCH');

    // Two patients with the same mobile and name: ambiguous, so nothing is shown.
    const b = await patient('Kavya Iyer', { mobile: a.mobile });
    await visit(b.id);
    const two = await discover('kavya@sbx', { name: 'Kavya Iyer', mobile: a.mobile });
    expect(two.answer.body.error.code).toBe('HIP-AMBIGUOUS-MATCH');

    // A patient who holds a different verified ABHA address is someone else.
    const c = await patient('Nisha Rao');
    await visit(c.id);
    const crypto = ctx.app.get(FieldCrypto);
    const tenantId = (await ctx.prisma.patient.findUniqueOrThrow({ where: { id: c.id } })).tenantId;
    await ctx.prisma.patientAbha.create({ data: { tenantId, patientId: c.id, status: 'VERIFIED', environment: 'mock', method: 'ABHA_OTP' } });
    await ctx.prisma.patientAbhaAddress.create({ data: { tenantId, patientId: c.id, addressEnc: crypto.encrypt('nisha.real@sbx'), addressHash: crypto.index('nisha.real@sbx'), verified: true, environment: 'mock' } });
    expect((await discover('nisha.other@sbx', { name: 'Nisha Rao', mobile: c.mobile })).answer.body.error.code).toBe('HIP-NO-MATCH');

    // A medical record number (UHID) given by the patient also finds them.
    const d = await patient('Farah Khan');
    await visit(d.id);
    const byMr = await discover('farah@sbx', { name: 'Farah Khan', mobile: '9999999999' }, { unverifiedIdentifiers: [{ type: 'MR', value: d.uhid }] });
    expect(byMr.answer.body.matchedBy).toEqual(['MR']);
  });

  it('expires an OTP, limits attempts, and refuses a link that did not follow a discovery', async () => {
    const p = await patient('Anita Desai');
    await visit(p.id);
    await visit(p.id);
    const [b, a] = await contexts(p.id);
    expect((await init(randomUUID(), 'anita@sbx', [a.referenceNumber])).body.error.code).toBe('HIP-UNKNOWN-TRANSACTION');
    const d = await discover('anita@sbx', { name: 'Anita Desai', mobile: p.mobile });
    expect((await init(d.transactionId, 'anita@sbx', [randomUUID()])).body.error.code).toBe('HIP-UNKNOWN-TRANSACTION');

    const i = await init(d.transactionId, 'anita@sbx', [a.referenceNumber]);
    const real = ctx.clock.current;
    try {
      ctx.clock.current = new Date(real.getTime() + 11 * 60_000);
      const late = await confirm(i.body.link.referenceNumber, lastOtp(p.mobile)!);
      expect(late.body.error.code).toBe('HIP-OTP-EXPIRED');
    } finally {
      ctx.clock.current = real;
    }
    expect((await contexts(p.id)).find((c) => c.id === a.id).linkStatus).toBe('EXPIRED');

    const j = await init(d.transactionId, 'anita@sbx', [b.referenceNumber]);
    const codes = [];
    for (let k = 0; k < 5; k++) codes.push((await confirm(j.body.link.referenceNumber, `9${String(k).padStart(5, '0')}`)).body.error.code);
    expect(codes).toEqual(['HIP-OTP-INVALID', 'HIP-OTP-INVALID', 'HIP-OTP-INVALID', 'HIP-OTP-INVALID', 'HIP-OTP-ATTEMPTS']);
    expect((await confirm(j.body.link.referenceNumber, lastOtp(p.mobile)!)).body.error.code).toBe('HIP-UNKNOWN-LINK'); // even the right one, now
    expect((await contexts(p.id)).find((c) => c.id === b.id)).toMatchObject({ linkStatus: 'FAILED', linkError: 'Linking by the patient: too many wrong OTPs' });
  });

  it('limits OTP sessions per patient, so a forged request cannot grind through OTPs or flood a patient with SMS', async () => {
    const p = await patient('Ritu Bansal');
    await visit(p.id);
    const [c] = await contexts(p.id);
    const d = await discover('ritu@sbx', { name: 'Ritu Bansal', mobile: p.mobile });
    const before = sms.sent.length;
    const codes = [];
    for (let k = 0; k < 4; k++) codes.push((await init(d.transactionId, 'ritu@sbx', [c.referenceNumber])).body.error?.code ?? 'OTP_SENT');
    expect(codes).toEqual(['OTP_SENT', 'OTP_SENT', 'OTP_SENT', 'HIP-OTP-RATE-LIMITED']);
    expect(sms.sent.length - before).toBe(3); // no SMS for the refused one
    // Each hour the hourly limit passes; the daily one (10) still holds.
    const real = ctx.clock.current;
    const at = (minutes: number) => { ctx.clock.current = new Date(real.getTime() + minutes * 60_000); };
    const attempt = async () => (await init(d.transactionId, 'ritu@sbx', [c.referenceNumber])).body.error?.code ?? 'OTP_SENT';
    try {
      at(61);
      expect([await attempt(), await attempt(), await attempt(), await attempt()]).toEqual(['OTP_SENT', 'OTP_SENT', 'OTP_SENT', 'HIP-OTP-RATE-LIMITED']);
      at(122);
      expect([await attempt(), await attempt(), await attempt()]).toEqual(['OTP_SENT', 'OTP_SENT', 'OTP_SENT']); // 9 in all
      at(183);
      expect([await attempt(), await attempt()]).toEqual(['OTP_SENT', 'HIP-OTP-RATE-LIMITED']); // the 10th, then the daily limit
      at(25 * 60); // the next day
      expect(await attempt()).toBe('OTP_SENT');
    } finally {
      ctx.clock.current = real;
    }
  });

  it('says so, rather than pretending, when no SMS provider can send the OTP', async () => {
    const p = await patient('Zoya Ali');
    await visit(p.id);
    const [c] = await contexts(p.id);
    const d = await discover('zoya@sbx', { name: 'Zoya Ali', mobile: p.mobile });
    const sender = sms as unknown as { configured: boolean };
    sender.configured = false;
    try {
      const i = await init(d.transactionId, 'zoya@sbx', [c.referenceNumber]);
      expect(i.body.error).toEqual({ code: 'HIP-OTP-UNAVAILABLE', message: 'This facility cannot send the linking OTP at present' });
    } finally {
      sender.configured = true;
    }
    expect((await contexts(p.id))[0].linkStatus).toBe('NOT_LINKED');
  });

  it('checks every request, keeps it encrypted with only header names, and answers a repeat once', async () => {
    const p = await patient('Sara Joseph');
    await visit(p.id);
    const body = { transactionId: randomUUID(), patient: { id: 'sara@sbx', name: 'Sara Joseph', gender: 'F', yearOfBirth: 1990, verifiedIdentifiers: [{ type: 'MOBILE', value: p.mobile }] } };
    await fromAbdm('hip/patient/care-context/discover', body, { Authorization: '' }).res.expect(400);
    await fromAbdm('hip/patient/care-context/discover', body, { 'X-HIP-ID': 'IN0000000000' }).res.expect(404);
    await fromAbdm('hip/patient/care-context/discover', body, { TIMESTAMP: '2030-01-01T00:00:00Z' }).res.expect(400);

    const requestId = randomUUID();
    const send = () => ctx.http().post('/api/v3/hip/patient/care-context/discover')
      .set('Authorization', 'Bearer hiecm').set('REQUEST-ID', requestId).set('X-HIP-ID', HIP).set('TIMESTAMP', ctx.clock.current.toISOString()).send(body);
    await send().expect(202);
    await send().expect(202);
    await linking.idle();
    expect(mock.calls.filter((c) => c.body?.response?.requestId === requestId)).toHaveLength(1);
    const stored = await ctx.prisma.inboundRequest.findUniqueOrThrow({ where: { requestId } });
    expect(stored).toMatchObject({ kind: 'DISCOVER', status: 'ANSWERED', outcome: 'MATCHED', patientId: p.id });
    expect(stored.payloadEnc).not.toContain('Sara');
    expect(stored.headerNames).toEqual(expect.arrayContaining(['authorization', 'request-id', 'x-hip-id', 'timestamp']));
    expect(stored.headerNames.join(' ')).not.toContain('hiecm'); // names only, never values
    const logs = await ctx.prisma.abdmLog.findMany({ where: { direction: 'IN', operation: { startsWith: 'm2.inbound.' } }, select: { errorCode: true } });
    expect(logs.map((l) => l.errorCode)).toEqual(expect.arrayContaining(['NO_TOKEN', 'UNKNOWN_FACILITY', 'BAD_TIMESTAMP', 'DUPLICATE']));
  });
});
