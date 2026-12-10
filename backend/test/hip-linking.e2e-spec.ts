import { randomUUID } from 'node:crypto';
import { HipLinkingService } from '../src/abdm/hip/linking.service';
import { ScanShareService } from '../src/abdm/scan-share.service';
import { ABDM_MOCK, type MockAbdm } from '../src/abdm/client/mock-transport';
import { FieldCrypto } from '../src/abdm/crypto';
import { STRONG_PW, SUPER, TestCtx, bearer, bootstrap, tokensFor } from './helpers';

// Clock frozen at Wed 2030-05-15 07:30 IST (02:00 UTC). Runs against the ABDM simulator (ABDM_MODE=mock).
const BASE_SLOT = Date.parse('2030-05-15T03:30:00.000Z');
const slotIso = (i: number) => new Date(BASE_SLOT + i * 15 * 60_000).toISOString();
const HIP = 'IN2910000099';

describe('M2 step 9: HIP-initiated linking and SMS (e2e, simulator)', () => {
  let ctx: TestCtx;
  let linking: HipLinkingService;
  let mock: MockAbdm;
  let admin: string;
  let f1: string;
  let f2: string;
  const tok: Record<string, string> = {};
  const id: Record<string, string> = {};
  let slot = 0;
  let phone = 9810000000;

  const call = (method: 'get' | 'post' | 'put', path: string, token: string, body?: object) => {
    const r = ctx.http()[method](path).set(bearer(token));
    return body === undefined ? r : r.send(body);
  };
  const m2Calls = (suffix: string) => mock.calls.filter((c) => c.url.endsWith(suffix));
  const contexts = async (patient: string) => (await call('get', `/api/v1/patients/${patient}/care-contexts`, tok.doc).expect(200)).body.items as any[];
  const state = async (patient: string) => (await call('get', `/api/v1/patients/${patient}/abdm-linking`, tok.rec).expect(200)).body;

  async function staff(key: string, role: string, facilityIds = (): string[] => [f1]) {
    const email = `${key}@phi-hospital.test`;
    const r = await call('post', '/api/v1/users', admin, { email, fullName: `Staff ${key}`, password: STRONG_PW, role, facilityIds: facilityIds() });
    expect(r.status).toBe(201);
    id[key] = r.body.id;
    tok[key] = (await tokensFor(ctx, email, STRONG_PW, 'phi-hospital')).accessToken;
  }
  /** A patient, optionally holding a verified ABHA address (as M1 linking would leave it). */
  async function patient(abhaAddress?: string, name = `Link Patient ${phone}`) {
    const p = await call('post', '/api/v1/patients', tok.rec, { fullName: name, dateOfBirth: '1988-07-05', gender: 'FEMALE', phone: `+91${phone++}`, facilityId: f1 });
    expect(p.status).toBe(201);
    if (abhaAddress) {
      const crypto = ctx.app.get(FieldCrypto);
      const tenantId = p.body.tenantId as string;
      await ctx.prisma.patientAbha.create({ data: { tenantId, patientId: p.body.id, status: 'VERIFIED', environment: 'mock', method: 'ABHA_OTP' } });
      await ctx.prisma.patientAbhaAddress.create({
        data: { tenantId, patientId: p.body.id, addressEnc: crypto.encrypt(abhaAddress), addressHash: crypto.index(abhaAddress), verified: true, environment: 'mock' },
      });
    }
    return p.body.id as string;
  }
  /** A completed visit with a prescription: two shareable records (consultation and prescription). */
  async function visit(p: string, facility = f1, doctor = 'doc', lab = false) {
    const a = await call('post', '/api/v1/appointments', tok.rec, { patientId: p, doctorId: id[doctor], facilityId: facility, startsAt: slotIso(slot++) });
    expect(a.status).toBe(201);
    await call('post', `/api/v1/appointments/${a.body.id}/check-in`, tok.rec, {}).expect(200);
    const enc = (await call('post', '/api/v1/encounters', tok[doctor], { appointmentId: a.body.id }).expect(201)).body.id as string;
    await call('post', `/api/v1/encounters/${enc}/diagnoses`, tok[doctor], { description: 'Hypothyroidism', type: 'PRIMARY' }).expect(201);
    await call('post', `/api/v1/encounters/${enc}/prescriptions`, tok[doctor], { items: [{ medicineName: 'Levothyroxine 50 mcg', dose: '1 tablet', frequency: 'OD', durationDays: 30, quantity: 30 }] }).expect(201);
    // A lab order must be placed while the visit is open; its result can come later.
    const order = lab ? (await call('post', '/api/v1/lab-orders', tok[doctor], { encounterId: enc, tests: [{ testName: 'TSH' }] }).expect(201)).body.items[0].id as string : '';
    await call('post', `/api/v1/encounters/${enc}/complete`, tok[doctor], {}).expect(200);
    await linking.idle();
    return { enc, order };
  }
  async function labResult(order: string, body: object) {
    for (const step of ['collect-sample', 'start-processing']) await call('post', `/api/v1/lab-orders/${order}/${step}`, tok.lab1, {}).expect(200);
    await call('post', `/api/v1/lab-orders/${order}/result`, tok.lab1, body).expect(201);
    await call('post', `/api/v1/lab-orders/${order}/approve`, tok.lab2, {}).expect(200);
    await linking.idle();
  }

  beforeAll(async () => {
    ctx = await bootstrap();
    ctx.clock.tickMs = 1; // requests made in one flow need distinct times for "newest first" to mean anything
    linking = ctx.app.get(HipLinkingService);
    mock = ctx.app.get(ABDM_MOCK);
    const superToken = (await tokensFor(ctx, SUPER.email, SUPER.password)).accessToken;
    await call('post', '/api/v1/tenants', superToken, { name: 'phi-hospital', code: 'phi-hospital', admin: { email: 'admin@phi-hospital.test', fullName: 'Admin', password: STRONG_PW } }).expect(201);
    admin = (await tokensFor(ctx, 'admin@phi-hospital.test', STRONG_PW, 'phi-hospital')).accessToken;
    f1 = (await call('post', '/api/v1/facilities', admin, { name: 'Main Campus', code: 'MAIN' })).body.id;
    f2 = (await call('post', '/api/v1/facilities', admin, { name: 'Unregistered Branch', code: 'BR' })).body.id;
    await call('put', `/api/v1/abdm/facilities/${f1}`, superToken, { hipId: HIP }).expect(200);
    for (const [k, r] of [['doc', 'DOCTOR'], ['lab1', 'LAB_STAFF'], ['lab2', 'LAB_STAFF']] as const) await staff(k, r);
    await staff('rec', 'RECEPTIONIST', () => [f1, f2]);
    await staff('branchDoc', 'DOCTOR', () => [f2]);
    for (const [d, f] of [['doc', f1], ['branchDoc', f2]] as const) {
      await call('put', `/api/v1/doctors/${id[d]}/schedules`, admin, { facilityId: f, entries: [{ dayOfWeek: 3, start: '09:00', end: '17:00', slotMinutes: 15 }] }).expect(200);
    }
  });

  afterAll(async () => {
    await ctx.app.close();
  });

  it('HIP_INTI_LINK_504/505: gets a link token and links the visit on its own once records are saved', async () => {
    const p = await patient('asha.link@sbx');
    const before = m2Calls('/token/generate-token').length;
    await visit(p);

    const [c] = await contexts(p);
    expect(c).toMatchObject({ linkStatus: 'LINKED', linkError: null });
    expect(c.linkedAt).toBeTruthy();
    const tokenCalls = m2Calls('/token/generate-token').slice(before);
    expect(tokenCalls).toHaveLength(1);
    expect(tokenCalls[0]!.body).toEqual({ abhaAddress: 'asha.link@sbx', name: expect.stringMatching(/^Link Patient/), gender: 'F', yearOfBirth: 1988 });
    expect(tokenCalls[0]!.headers).toMatchObject({ 'X-HIP-ID': HIP, 'X-CM-ID': 'sbx', Authorization: 'Bearer mock-gateway-token' });

    const linkCall = m2Calls('/link/carecontext').at(-1)!;
    expect(linkCall.headers['X-LINK-TOKEN']).toMatch(/^mock-link-/);
    expect(linkCall.body.abhaAddress).toBe('asha.link@sbx');
    // One entry per HI type; each lists the visit, with a count equal to the visits listed.
    expect(linkCall.body.patient.map((g: any) => g.hiType).sort()).toEqual(['OPConsultation', 'Prescription']);
    for (const g of linkCall.body.patient) {
      expect(g.careContexts).toEqual([{ referenceNumber: c.referenceNumber, display: c.display }]);
      expect(g.count).toBe(1);
    }
    expect(JSON.stringify(linkCall.body)).not.toMatch(/Hypothyroidism|Levothyroxine/);

    const s = await state(p);
    expect(s.tokens).toHaveLength(1);
    expect(s.tokens[0]).toMatchObject({ status: 'ACTIVE', hipId: HIP });
    expect(s.requests.map((r: any) => [r.operation, r.status]).reverse()).toEqual([['LINK_TOKEN', 'ANSWERED'], ['LINK_CARE_CONTEXT', 'ANSWERED']]);
    expect(JSON.stringify(s)).not.toContain('mock-link-'); // the token value never leaves the server
    const stored = await ctx.prisma.linkToken.findFirstOrThrow({ where: { patientId: p } });
    expect(stored.tokenEnc).not.toContain('mock-link-'); // stored encrypted

    // HIP_INTI_LINK_504 reuse: a second visit is linked with the stored token, without a new token request.
    const tokensBefore = m2Calls('/token/generate-token').length;
    await visit(p);
    expect(m2Calls('/token/generate-token').length).toBe(tokensBefore);
    expect(m2Calls('/link/carecontext').at(-1)!.headers['X-LINK-TOKEN']).toBe(linkCall.headers['X-LINK-TOKEN']);
    expect((await contexts(p)).map((x) => x.linkStatus)).toEqual(['LINKED', 'LINKED']);
  });

  it('sends one link for visits that two workers try to link at the same moment', async () => {
    const p = await patient('two.workers@sbx');
    await visit(p); // linked; the token is now stored
    // Two more visits with records, created while the facility was unregistered so nothing linked them yet.
    await ctx.prisma.abdmFacility.updateMany({ where: { hipId: HIP }, data: { isActive: false } });
    await visit(p);
    await visit(p);
    await ctx.prisma.abdmFacility.updateMany({ where: { hipId: HIP }, data: { isActive: true } });
    const open = (await contexts(p)).filter((c) => c.linkStatus === 'NOT_LINKED');
    expect(open).toHaveLength(2);
    const before = await ctx.prisma.hiecmRequest.count({ where: { patientId: p, operation: 'LINK_CARE_CONTEXT' } });
    await Promise.all(open.map((c) => linking.link(c.id)));
    await linking.idle();
    const sent = await ctx.prisma.hiecmRequest.findMany({ where: { patientId: p, operation: 'LINK_CARE_CONTEXT' }, orderBy: { sentAt: 'asc' } });
    expect(sent.length - before).toBe(1);
    expect([...sent.at(-1)!.careContextIds].sort()).toEqual(open.map((c) => c.id).sort());
    expect((await contexts(p)).map((c) => c.linkStatus)).toEqual(['LINKED', 'LINKED', 'LINKED']);
  });

  it('does not send a visit again in the moment after ABDM confirmed it and before it is marked linked', async () => {
    const p = await patient('confirm.window@sbx');
    await visit(p); // linked; the token is stored
    await ctx.prisma.abdmFacility.updateMany({ where: { hipId: HIP }, data: { isActive: false } });
    await visit(p);
    await ctx.prisma.abdmFacility.updateMany({ where: { hipId: HIP }, data: { isActive: true } });
    const open = (await ctx.prisma.careContext.findMany({ where: { patientId: p, linkStatus: 'NOT_LINKED' } }))[0]!;
    const token = await ctx.prisma.linkToken.findFirstOrThrow({ where: { patientId: p, status: 'ACTIVE' } });
    // The callback has been recorded as answered, but the visit has not yet been moved to LINKED.
    await ctx.prisma.hiecmRequest.create({
      data: { requestId: randomUUID(), operation: 'LINK_CARE_CONTEXT', tenantId: open.tenantId, facilityId: open.facilityId, hipId: HIP, patientId: p, careContextIds: [open.id], linkTokenId: token.id, status: 'ANSWERED', sentAt: ctx.clock.current, answeredAt: ctx.clock.current },
    });
    await ctx.prisma.careContext.update({ where: { id: open.id }, data: { linkStatus: 'INITIATED' } });
    const before = await ctx.prisma.hiecmRequest.count({ where: { patientId: p, operation: 'LINK_CARE_CONTEXT' } });
    await linking.link(open.id);
    await linking.idle();
    expect(await ctx.prisma.hiecmRequest.count({ where: { patientId: p, operation: 'LINK_CARE_CONTEXT' } })).toBe(before);
  });

  it('never links records under an ABHA address that is only self-declared (Scan and Share)', async () => {
    const p = await patient();
    const crypto = ctx.app.get(FieldCrypto);
    const row = await ctx.prisma.patient.findUniqueOrThrow({ where: { id: p } });
    await ctx.prisma.patientAbha.create({ data: { tenantId: row.tenantId, patientId: p, status: 'SELF_SHARED', environment: 'mock', method: 'SCAN_SHARE' } });
    await ctx.prisma.patientAbhaAddress.create({ data: { tenantId: row.tenantId, patientId: p, addressEnc: crypto.encrypt('selfdeclared@sbx'), addressHash: crypto.index('selfdeclared@sbx'), verified: false, environment: 'mock' } });
    const tokens = m2Calls('/token/generate-token').length;
    const links = m2Calls('/link/carecontext').length;
    await visit(p);
    const [c] = await contexts(p);
    expect(c.linkStatus).toBe('NOT_LINKED');
    expect(m2Calls('/token/generate-token').length).toBe(tokens);
    expect(m2Calls('/link/carecontext').length).toBe(links);
    // Treated like a patient with no address: ABDM's SMS with a deep link, so the patient links it themselves.
    expect(c.smsNotifiedAt).toBeTruthy();

    // Once the address is verified (for example through an ABHA login), the waiting visit links.
    await ctx.prisma.patientAbhaAddress.updateMany({ where: { patientId: p }, data: { verified: true } });
    await linking.link(c.id);
    await linking.idle();
    expect((await contexts(p))[0].linkStatus).toBe('LINKED');
  });

  it('a patient registered through Scan and Share: visits wait for a verified address, then link', async () => {
    // The patient scans the counter QR; ABDM sends the profile, which stays self-declared.
    await call('post', '/api/v1/abdm/counters', admin, { facilityId: f1, code: 'QR1', name: 'QR desk' }).expect(201);
    const share = await ctx.http().post('/api/v3/hip/patient/share')
      .set('Authorization', 'Bearer abdm').set('REQUEST-ID', randomUUID()).set('X-HIP-ID', HIP).set('TIMESTAMP', ctx.clock.current.toISOString())
      .send({
        intent: 'PROFILE_SHARE', metaData: { hipId: HIP, context: 'QR1' },
        profile: { patient: { abhaNumber: '91-7777-8888-9999', abhaAddress: 'qr.walkin@sbx', name: 'Walk In Scanner', gender: 'M', dayOfBirth: '3', monthOfBirth: '2', yearOfBirth: '1979', phoneNumber: '9811122233' } },
      });
    expect(share.status).toBe(200);
    await ctx.app.get(ScanShareService).idle();
    const p = (await ctx.prisma.patient.findFirstOrThrow({ where: { fullName: 'Walk In Scanner' } })).id;
    expect(await ctx.prisma.patientAbha.findUniqueOrThrow({ where: { patientId: p } })).toMatchObject({ status: 'SELF_SHARED', method: 'SCAN_SHARE' });
    expect(await ctx.prisma.patientAbhaAddress.findFirstOrThrow({ where: { patientId: p } })).toMatchObject({ verified: false, preferred: true });

    // They are seen by a doctor. Nothing is sent to ABDM under the self-declared address; ABDM's SMS goes out instead.
    const tokens = m2Calls('/token/generate-token').length;
    const links = m2Calls('/link/carecontext').length;
    await visit(p);
    const [c] = await contexts(p);
    expect(c).toMatchObject({ linkStatus: 'NOT_LINKED' });
    expect(c.smsNotifiedAt).toBeTruthy();
    expect(m2Calls('/token/generate-token').length).toBe(tokens);
    expect(m2Calls('/link/carecontext').length).toBe(links);

    // Staff verify the ABHA (as the ABHA desk does after an OTP): the waiting visit links on its own.
    await ctx.prisma.patientAbhaAddress.updateMany({ where: { patientId: p }, data: { verified: true } });
    await ctx.prisma.patientAbha.update({ where: { patientId: p }, data: { status: 'VERIFIED' } });
    await linking.link(c.id);
    await linking.idle();
    expect((await contexts(p))[0].linkStatus).toBe('LINKED');
    expect(m2Calls('/link/carecontext').at(-1)!.body.abhaAddress).toBe('qr.walkin@sbx');
  });

  it('HIP_INTI_LINK_505 update: tells ABDM when a linked visit gets a new record', async () => {
    const p = await patient('ravi.notify@sbx');
    const { order } = await visit(p, f1, 'doc', true);
    await labResult(order, { value: '8.2', unit: 'mIU/L', flag: 'HIGH', conclusion: 'Raised TSH' });

    const [c] = await contexts(p);
    // The report is new; the consultation document also gets a new version (it lists the order's status).
    const notes = m2Calls('/link/context/notify').filter((x) => x.body.notification.careContext.careContextReference === c.referenceNumber);
    expect(notes.map((x) => x.body.notification.hiTypes[0]).sort()).toEqual(['DiagnosticReport', 'OPConsultation']);
    const n = notes.find((x) => x.body.notification.hiTypes[0] === 'DiagnosticReport')!;
    expect(n.body.notification).toMatchObject({
      patient: { id: 'ravi.notify@sbx' }, careContext: { patientReference: 'ravi.notify@sbx', careContextReference: c.referenceNumber },
      hiTypes: ['DiagnosticReport'], hip: { id: HIP },
    });
    expect(c.linkStatus).toBe('LINKED');
    const s = await state(p);
    expect(s.requests.find((r: any) => r.operation === 'CONTEXT_NOTIFY')).toMatchObject({ status: 'ANSWERED' });
  });

  it('HIP_INIT_NOTIFY_HIECM: a patient with no ABHA address gets ABDM\'s SMS with a deep link, once per visit', async () => {
    const p = await patient();
    const before = m2Calls('/sms/notify2').length;
    const { order } = await visit(p, f1, 'doc', true);
    const sms = m2Calls('/sms/notify2').slice(before);
    expect(sms).toHaveLength(1);
    const mobile = (await ctx.prisma.patient.findUniqueOrThrow({ where: { id: p } })).phone.slice(-10);
    expect(sms[0]!.body).toEqual({ notification: { phoneNo: mobile, hip: { id: HIP, name: 'Main Campus' } } }); // only phoneNo and hip
    const [c] = await contexts(p);
    expect(c.linkStatus).toBe('NOT_LINKED'); // an SMS is not a link
    const s = await state(p);
    expect(s).toMatchObject({ abhaAddress: null, smsTo: `${mobile.slice(0, 2)}*****${mobile.slice(7)}` });
    expect(s.requests[0]).toMatchObject({ operation: 'SMS_NOTIFY', status: 'ANSWERED' });

    // Another record on the same visit does not send a second SMS.
    await labResult(order, { value: '2.1', conclusion: 'Normal' });
    expect((await state(p)).requests.filter((r: any) => r.operation === 'SMS_NOTIFY')).toHaveLength(1);
    expect(m2Calls('/sms/notify2').length).toBe(before + 1);
  });

  it('names a refusal and its cause, and explains ABDM\'s duplicate answer on a retry', async () => {
    const p = await patient('nouser.ghost@sbx');
    await visit(p);
    let [c] = await contexts(p);
    expect(c).toMatchObject({ linkStatus: 'FAILED', linkError: 'Asking ABDM for a link token: refused. ABDM-9999, User not found' });
    let s = await state(p);
    expect(s.requests[0]).toMatchObject({ operation: 'LINK_TOKEN', status: 'REFUSED', errorCode: 'ABDM-9999', httpStatus: 400 });
    expect(s.tokens[0]).toMatchObject({ status: 'FAILED' });

    await call('post', `/api/v1/care-contexts/${c.id}/link`, tok.rec).expect(202);
    await linking.idle();
    [c] = await contexts(p);
    expect(c.linkStatus).toBe('FAILED');
    expect(c.linkError).toContain('duplicate of an earlier request. The earlier refusal names the real cause');
    s = await state(p);
    expect(s.requests[0]).toMatchObject({ status: 'REFUSED', errorCode: 'ABDM-1092' });

    // Details ABDM does not match: accepted, then refused on the callback.
    const q = await patient('nomatch.person@sbx');
    await visit(q);
    const [d] = await contexts(q);
    expect(d).toMatchObject({ linkStatus: 'FAILED', linkError: 'Asking ABDM for a link token: ABDM-1036, Data does not matched' });
    expect((await state(q)).requests[0]).toMatchObject({ operation: 'LINK_TOKEN', status: 'FAILED', errorCode: 'ABDM-1036' });
  });

  it('stops waiting for a callback that never comes, and says what to check', async () => {
    const p = await patient('silent.one@sbx');
    await visit(p);
    let [c] = await contexts(p);
    expect(c.linkStatus).toBe('INITIATED'); // accepted, waiting
    const real = ctx.clock.current;
    try {
      ctx.clock.current = new Date(real.getTime() + 11 * 60_000);
      await linking.link(c.id);
      await linking.idle();
    } finally {
      ctx.clock.current = real;
    }
    const s = await state(p);
    const first = s.requests.at(-1);
    expect(first).toMatchObject({ operation: 'LINK_TOKEN', status: 'NO_ANSWER' });
    expect(s.tokens.at(-1)).toMatchObject({ status: 'FAILED', errorMessage: expect.stringContaining('Check that a callback URL is registered') });
    expect(s.requests[0]).toMatchObject({ operation: 'LINK_TOKEN', status: 'ACCEPTED' }); // asked again
    [c] = await contexts(p);
    expect(c.linkStatus).toBe('INITIATED');
  });

  it('accepts only callbacks that answer a call we made, for a facility we serve', async () => {
    const p = await patient('check.callbacks@sbx');
    await visit(p);
    const answered = await ctx.prisma.hiecmRequest.findFirstOrThrow({ where: { patientId: p, operation: 'LINK_CARE_CONTEXT' } });
    const send = (route: string, headers: Record<string, string>, body: object) => {
      let r = ctx.http().post(`/api/v3/${route}`);
      for (const [k, v] of Object.entries(headers)) r = r.set(k, v);
      return r.send(body);
    };
    const good = () => ({ Authorization: 'Bearer anything', 'REQUEST-ID': randomUUID(), 'X-HIP-ID': HIP, TIMESTAMP: ctx.clock.current.toISOString() });
    const ok = { status: 'Successfully Linked care context', response: { requestId: answered.requestId } };

    await send('link/on_carecontext', { ...good(), Authorization: '' }, ok).expect(400);
    await send('link/on_carecontext', { ...good(), 'X-HIP-ID': 'IN0000000000' }, ok).expect(404);
    await send('link/on_carecontext', { ...good(), TIMESTAMP: '2030-01-01T00:00:00Z' }, ok).expect(400);
    await send('link/on_carecontext', good(), { ...ok, response: { requestId: randomUUID() } }).expect(400); // not ours
    await send('hip/token/on-generate-token', good(), { linkToken: 'forged', abhaAddress: 'x@sbx', response: { requestId: answered.requestId } }).expect(400); // wrong kind
    await send('link/on_carecontext', good(), { error: { code: 'ABDM-1037', message: 'late failure' }, response: { requestId: answered.requestId } }).expect(202); // replay: acknowledged, ignored
    const [c] = await contexts(p);
    expect(c.linkStatus).toBe('LINKED');
    const logs = await ctx.prisma.abdmLog.findMany({ where: { direction: 'IN', operation: { startsWith: 'm2.callback.' } }, select: { errorCode: true } });
    expect(logs.map((l) => l.errorCode)).toEqual(expect.arrayContaining(['NO_TOKEN', 'UNKNOWN_FACILITY', 'BAD_TIMESTAMP', 'UNKNOWN_REQUEST', 'DUPLICATE']));
  });

  it('ABDM-1037 on the callback leaves the visit unlinked', async () => {
    const p = await patient('count.check@sbx');
    await visit(p);
    const token = await ctx.prisma.linkToken.findFirstOrThrow({ where: { patientId: p, status: 'ACTIVE' } });
    const cc = (await contexts(p))[0];
    // Put the visit back to unlinked and send a link with a wrong count straight to the simulator.
    await ctx.prisma.careContext.update({ where: { id: cc.id }, data: { linkStatus: 'NOT_LINKED', linkedAt: null } });
    const requestId = randomUUID();
    await ctx.prisma.hiecmRequest.create({
      data: { requestId, operation: 'LINK_CARE_CONTEXT', tenantId: token.tenantId, facilityId: token.facilityId, hipId: HIP, patientId: p, careContextIds: [cc.id], linkTokenId: token.id, status: 'ACCEPTED', sentAt: ctx.clock.current },
    });
    await ctx.prisma.careContext.update({ where: { id: cc.id }, data: { linkStatus: 'INITIATED' } });
    const link = m2Calls('/link/carecontext').at(-1)!;
    await mock.fetch(link.url, {
      method: 'POST',
      headers: { ...link.headers, 'REQUEST-ID': requestId },
      body: JSON.stringify({ ...link.body, patient: link.body.patient.map((g: any) => ({ ...g, count: g.count + 1 })) }),
    });
    await linking.idle();
    const [c] = await contexts(p);
    expect(c).toMatchObject({ linkStatus: 'FAILED', linkError: 'Linking: ABDM-1037, Counter and Care context count mismatch' });
  });

  it('links nothing for a facility not registered with ABDM, and the desk is told why', async () => {
    const p = await patient('branch.patient@sbx');
    const before = mock.calls.length;
    await visit(p, f2, 'branchDoc');
    expect(mock.calls.slice(before).filter((c) => c.url.includes('/hiecm/'))).toEqual([]);
    const branch = (await call('get', `/api/v1/patients/${p}/care-contexts`, tok.branchDoc).expect(200)).body.items[0];
    expect(branch.linkStatus).toBe('NOT_LINKED');
    const r = await call('post', `/api/v1/care-contexts/${branch.id}/link`, tok.branchDoc).expect(409);
    expect(r.body.message).toBe('This facility is not registered with ABDM (no HFR id mapped), so its visits cannot be linked');
    await call('post', `/api/v1/care-contexts/${branch.id}/link`, tok.lab1).expect(403);
  });

  it('links the visits that already have records when the patient\'s ABHA is linked later', async () => {
    const p = await patient();
    await visit(p);
    expect((await contexts(p))[0].linkStatus).toBe('NOT_LINKED');
    const crypto = ctx.app.get(FieldCrypto);
    const tenantId = (await ctx.prisma.patient.findUniqueOrThrow({ where: { id: p } })).tenantId;
    await ctx.prisma.patientAbha.create({ data: { tenantId, patientId: p, status: 'VERIFIED', environment: 'mock', method: 'ABHA_OTP' } });
    await ctx.prisma.patientAbhaAddress.create({ data: { tenantId, patientId: p, addressEnc: crypto.encrypt('late.abha@sbx'), addressHash: crypto.index('late.abha@sbx'), verified: true, environment: 'mock' } });
    // What AbhaService.link queues in the same transaction as the ABHA link.
    await ctx.prisma.job.create({ data: { type: 'abdm.link-patient', payload: { patientId: p }, maxAttempts: 5, runAt: ctx.clock.current } });
    await linking.idle();
    expect((await contexts(p))[0].linkStatus).toBe('LINKED');
  });
});
