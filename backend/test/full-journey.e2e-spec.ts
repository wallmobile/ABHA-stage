import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { ABDM_MOCK, type MockAbdm } from '../src/abdm/client/mock-transport';
import { FieldCrypto } from '../src/abdm/crypto';
import { DataFlowService } from '../src/abdm/hip/data-flow.service';
import { decrypt, generateKeyMaterial } from '../src/abdm/hip/fidelius';
import { HipLinkingService } from '../src/abdm/hip/linking.service';
import { OTP_SENDER, type SimulatedOtpSender } from '../src/abdm/hip/otp-sender';
import { STRONG_PW, SUPER, TestCtx, bearer, bootstrap, tokensFor } from './helpers';

// One hospital, from registration to a consented transfer, across every M2 step in a single run. ABDM and the HIU are played by this test.
const BASE_SLOT = Date.parse('2030-05-15T03:30:00.000Z');
const slotIso = (i: number) => new Date(BASE_SLOT + i * 15 * 60_000).toISOString();
const HIP = 'IN2910000066';
const PUSH = 'https://hiu.example.test/health-information/transfer';
const SPKI_PREFIX = Buffer.from('MIIBMTCB6gYHKoZIzj0CATCB3gIBATArBgcqhkjOPQEBAiB/////////////////////////////////////////7TBEBCAqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqYSRShRAQge0Je0Je0Je0Je0Je0Je0Je0Je0Je0Je0JgtenHcQyGQEQQQqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq0kWiCuGaG4oIa04B7dLHdI0UySPU1+bXxhsinpxaJ+ztPZAiAQAAAAAAAAAAAAAAAAAAAAFN753qL3nNZYEmMaXPXT7QIBCANCAAQ', 'base64');
const spki = (rawPublicKey: string) => Buffer.concat([SPKI_PREFIX.subarray(0, SPKI_PREFIX.length - 1), Buffer.from(rawPublicKey, 'base64')]).toString('base64');

describe('M2 step 13: the whole journey, end to end (simulator)', () => {
  let ctx: TestCtx;
  let linking: HipLinkingService;
  let flow: DataFlowService;
  let mock: MockAbdm;
  let sms: SimulatedOtpSender;
  let admin: string;
  let superToken: string;
  let otherAdmin: string;
  let f1: string;
  let dept: string;
  const tok: Record<string, string> = {};
  const id: Record<string, string> = {};
  const hiuKeys = generateKeyMaterial();

  const call = (method: 'get' | 'post' | 'put', path: string, token: string, body?: object) => {
    const r = ctx.http()[method](path).set(bearer(token));
    return body === undefined ? r : r.send(body);
  };
  const fromAbdm = (route: string, body: object) => {
    const requestId = randomUUID();
    const r = ctx.http().post(`/api/v3/${route}`).set('Authorization', 'Bearer hiecm').set('REQUEST-ID', requestId).set('X-HIP-ID', HIP).set('TIMESTAMP', ctx.clock.current.toISOString());
    return { requestId, res: r.send(body) };
  };
  const answerTo = (requestId: string) => mock.calls.find((c) => c.body?.response?.requestId === requestId);
  const contexts = async (patient: string) => (await call('get', `/api/v1/patients/${patient}/care-contexts`, tok.doc).expect(200)).body.items as any[];
  const idle = async () => {
    await linking.idle();
    await flow.idle();
  };

  async function staff(key: string, role: string) {
    const email = `${key}@journey-hospital.test`;
    const r = await call('post', '/api/v1/users', admin, { email, fullName: `Staff ${key}`, password: STRONG_PW, role, facilityIds: [f1] });
    expect(r.status).toBe(201);
    id[key] = r.body.id;
    tok[key] = (await tokensFor(ctx, email, STRONG_PW, 'journey-hospital')).accessToken;
  }

  beforeAll(async () => {
    ctx = await bootstrap();
    linking = ctx.app.get(HipLinkingService);
    flow = ctx.app.get(DataFlowService);
    mock = ctx.app.get(ABDM_MOCK);
    sms = ctx.app.get(OTP_SENDER);
    superToken = (await tokensFor(ctx, SUPER.email, SUPER.password)).accessToken;
    for (const code of ['journey-hospital', 'bystander-hospital']) {
      await call('post', '/api/v1/tenants', superToken, { name: code, code, admin: { email: `admin@${code}.test`, fullName: 'Admin', password: STRONG_PW } }).expect(201);
    }
    admin = (await tokensFor(ctx, 'admin@journey-hospital.test', STRONG_PW, 'journey-hospital')).accessToken;
    otherAdmin = (await tokensFor(ctx, 'admin@bystander-hospital.test', STRONG_PW, 'bystander-hospital')).accessToken;
    f1 = (await call('post', '/api/v1/facilities', admin, { name: 'Journey Main', code: 'MAIN' })).body.id;
    dept = (await call('post', '/api/v1/departments', admin, { facilityId: f1, name: 'General Medicine' }).expect(201)).body.id;
    await call('put', `/api/v1/abdm/facilities/${f1}`, superToken, { hipId: HIP }).expect(200);
    for (const [k, r] of [['doc', 'DOCTOR'], ['rec', 'RECEPTIONIST'], ['nurse', 'NURSE'], ['lab1', 'LAB_STAFF'], ['lab2', 'LAB_STAFF']] as const) await staff(k, r);
    await call('put', `/api/v1/users/${id.doc}/practitioner`, admin, { qualification: 'MBBS, MD (Medicine)', registrationNumber: 'kmc-12345', registrationCouncil: 'Karnataka Medical Council', specialty: 'General Medicine', hprId: '71123456789012' }).expect(200);
    await call('put', `/api/v1/doctors/${id.doc}/schedules`, admin, { facilityId: f1, entries: [{ dayOfWeek: 3, start: '09:00', end: '17:00', slotMinutes: 15 }] }).expect(200);
  });

  afterAll(async () => {
    await ctx.app.close();
  });

  // The state the journey builds up, step by step.
  let ashaId: string;
  let ashaEnc: string;
  let order: string;
  let admissionId: string;

  it('1. registers a patient who already has a verified ABHA address', async () => {
    const p = await call('post', '/api/v1/patients', tok.rec, { fullName: 'Asha Journey', dateOfBirth: '1985-02-14', gender: 'FEMALE', phone: '+919840000001', facilityId: f1 });
    expect(p.status).toBe(201);
    ashaId = p.body.id;
    const crypto = ctx.app.get(FieldCrypto);
    await ctx.prisma.patientAbha.create({ data: { tenantId: p.body.tenantId, patientId: ashaId, status: 'VERIFIED', environment: 'mock', method: 'ABHA_OTP' } });
    await ctx.prisma.patientAbhaAddress.create({
      data: { tenantId: p.body.tenantId, patientId: ashaId, addressEnc: crypto.encrypt('asha.journey@sbx'), addressHash: crypto.index('asha.journey@sbx'), verified: true, environment: 'mock' },
    });
    expect((await call('get', `/api/v1/patients/${ashaId}/abdm-linking`, tok.rec).expect(200)).body).toBeDefined();
  });

  it('2. runs a full OPD visit: history, allergy, vitals, findings, diagnosis, prescription, lab order, completion', async () => {
    await call('post', `/api/v1/patients/${ashaId}/allergies`, tok.doc, { substance: 'Penicillin', code: '764146007', category: 'MEDICATION', reaction: 'Hives', severity: 'MODERATE', criticality: 'HIGH' }).expect(201);
    await call('post', `/api/v1/patients/${ashaId}/history`, tok.nurse, { kind: 'CONDITION', description: 'Hypothyroidism', onset: '2015' }).expect(201);
    const a = await call('post', '/api/v1/appointments', tok.rec, { patientId: ashaId, doctorId: id.doc, facilityId: f1, startsAt: slotIso(0) });
    expect(a.status).toBe(201);
    await call('post', `/api/v1/appointments/${a.body.id}/check-in`, tok.rec, {}).expect(200);
    ashaEnc = (await call('post', '/api/v1/encounters', tok.doc, { appointmentId: a.body.id }).expect(201)).body.id;
    await call('post', `/api/v1/encounters/${ashaEnc}/vitals`, tok.nurse, { pulse: 78, systolic: 120, diastolic: 80, temperatureC: 37.1 }).expect(201);
    await call('put', `/api/v1/encounters/${ashaEnc}/consultation`, tok.doc, { chiefComplaints: [{ complaint: 'Tiredness', duration: '2 weeks' }], examination: 'No goitre', treatmentPlan: 'Adjust dose' }).expect(200);
    await call('post', `/api/v1/encounters/${ashaEnc}/diagnoses`, tok.doc, { description: 'Hypothyroidism', type: 'PRIMARY' }).expect(201);
    await call('post', `/api/v1/encounters/${ashaEnc}/prescriptions`, tok.doc, { items: [{ medicineName: 'Levothyroxine 50 mcg', dose: '1 tablet', frequency: 'OD', durationDays: 30, quantity: 30, route: 'ORAL', timing: 'EMPTY_STOMACH' }, { medicineName: 'Calcium carbonate 500 mg', dose: '1 tablet', frequency: 'BD', durationDays: 30, quantity: 60, route: 'ORAL', timing: 'AFTER_FOOD', instructions: 'Four hours apart from the thyroid tablet' }] }).expect(201);
    order = (await call('post', '/api/v1/lab-orders', tok.doc, { encounterId: ashaEnc, tests: [{ testName: 'TSH' }] }).expect(201)).body.items[0].id;
    await call('post', `/api/v1/encounters/${ashaEnc}/complete`, tok.doc, { departmentId: dept }).expect(200);
    await idle();
  });

  it('3. the visit became a care context and was linked on its own, with no clinical content sent to ABDM', async () => {
    const [c] = await contexts(ashaId);
    expect(c).toMatchObject({ linkStatus: 'LINKED', linkError: null });
    const link = mock.calls.filter((x) => x.url.endsWith('/link/carecontext')).at(-1)!;
    expect(link.body.abhaAddress).toBe('asha.journey@sbx');
    expect(JSON.stringify(link.body)).not.toMatch(/Hypothyroidism|Levothyroxine|Penicillin/);
  });

  it('4. the lab result is approved, and the new record is announced for the linked visit', async () => {
    const before = mock.calls.filter((c) => c.url.endsWith('/link/context/notify')).length;
    for (const step of ['collect-sample', 'start-processing']) await call('post', `/api/v1/lab-orders/${order}/${step}`, tok.lab1, {}).expect(200);
    await call('post', `/api/v1/lab-orders/${order}/result`, tok.lab1, { value: '8.2', unit: 'mIU/L', flag: 'HIGH', conclusion: 'Raised TSH' }).expect(201);
    await call('post', `/api/v1/lab-orders/${order}/approve`, tok.lab2, {}).expect(200);
    await idle();
    expect(mock.calls.filter((c) => c.url.endsWith('/link/context/notify')).length).toBeGreaterThan(before);
  });

  it('5. generates FHIR documents for the visit and they are real bundles', async () => {
    await call('post', '/api/v1/fhir-documents/generate', tok.doc, { sourceType: 'ENCOUNTER', sourceId: ashaEnc }).expect(201);
    const list = (await call('get', `/api/v1/fhir-documents?patientId=${ashaId}`, tok.doc).expect(200)).body.items as any[];
    expect(list.length).toBeGreaterThan(0);
    const one = (await call('get', `/api/v1/fhir-documents/${list[0].id}`, tok.doc).expect(200)).body;
    expect(one.bundle).toMatchObject({ resourceType: 'Bundle', type: 'document' });
    await call('get', `/api/v1/fhir-documents/${list[0].id}`, tok.rec).expect(403);
    // A doctor of another hospital gets "not found", not "forbidden": the record's existence is not revealed.
    const ofacility = (await call('post', '/api/v1/facilities', otherAdmin, { name: 'Bystander Main', code: 'MAIN' })).body.id;
    await call('post', '/api/v1/users', otherAdmin, { email: 'doc@bystander-hospital.test', fullName: 'Other Doc', password: STRONG_PW, role: 'DOCTOR', facilityIds: [ofacility] }).expect(201);
    const otherDoc = (await tokensFor(ctx, 'doc@bystander-hospital.test', STRONG_PW, 'bystander-hospital')).accessToken;
    await call('get', `/api/v1/fhir-documents/${list[0].id}`, otherDoc).expect(404);
  });

  it('6. admits a second patient and discharges them with a summary', async () => {
    const p = await call('post', '/api/v1/patients', tok.rec, { fullName: 'Bharat Inpatient', dateOfBirth: '1960-01-20', gender: 'MALE', phone: '+919840000002', facilityId: f1 });
    expect(p.status).toBe(201);
    const a = await call('post', '/api/v1/admissions', tok.rec, { patientId: p.body.id, facilityId: f1, attendingDoctorId: id.doc, reason: 'Community-acquired pneumonia' });
    expect(a.status).toBe(201);
    admissionId = a.body.id;
    await call('post', `/api/v1/admissions/${admissionId}/discharge`, tok.doc, {}).expect(409); // no draft
    await call('put', `/api/v1/admissions/${admissionId}/discharge-summary`, tok.doc, {
      presentingComplaints: 'Fever and cough for 5 days', finalDiagnosis: 'Community-acquired pneumonia', hospitalCourse: 'Treated with IV antibiotics.', investigations: 'Chest X-ray: consolidation',
      disposition: 'ROUTINE', conditionAtDischarge: 'IMPROVED', medications: [{ medicineName: 'Amoxicillin-clavulanate 625 mg', dose: '1 tablet', frequency: 'BD', durationDays: 5, route: 'ORAL', timing: 'AFTER_FOOD' }], advice: 'Fluids',
    }).expect(200);
    const done = await call('post', `/api/v1/admissions/${admissionId}/discharge`, tok.doc, {}).expect(200);
    expect(done.body.status).toBe('DISCHARGED');
    await idle();
    // He has no ABHA address, so his record exists but nothing was sent to ABDM about it.
    const mine = await contexts(p.body.id);
    expect(mine.length).toBeGreaterThan(0);
    expect(mine.every((c) => c.linkStatus !== 'LINKED')).toBe(true);
    expect(mock.calls.some((c) => JSON.stringify(c.body ?? {}).includes('Bharat'))).toBe(false);
  });

  it('7. a patient finds their visit from their own app and links it with an OTP from us', async () => {
    const mobile = '9840000003';
    const p = await call('post', '/api/v1/patients', tok.rec, { fullName: 'Chitra Discover', dateOfBirth: '1992-03-10', gender: 'FEMALE', phone: `+91${mobile}`, facilityId: f1 });
    const a = await call('post', '/api/v1/appointments', tok.rec, { patientId: p.body.id, doctorId: id.doc, facilityId: f1, startsAt: slotIso(3) });
    await call('post', `/api/v1/appointments/${a.body.id}/check-in`, tok.rec, {}).expect(200);
    const enc = (await call('post', '/api/v1/encounters', tok.doc, { appointmentId: a.body.id }).expect(201)).body.id;
    await call('post', `/api/v1/encounters/${enc}/diagnoses`, tok.doc, { description: 'Asthma', type: 'PRIMARY' }).expect(201);
    await call('post', `/api/v1/encounters/${enc}/prescriptions`, tok.doc, { items: [{ medicineName: 'Salbutamol inhaler', dose: '2 puffs', frequency: 'SOS', durationDays: 30, quantity: 1 }] }).expect(201);
    await call('post', `/api/v1/encounters/${enc}/complete`, tok.doc, {}).expect(200);
    await idle();
    const [c] = await contexts(p.body.id);
    expect(c.linkStatus).not.toBe('LINKED');

    const transactionId = randomUUID();
    const d = fromAbdm('hip/patient/care-context/discover', { transactionId, patient: { id: 'chitra@sbx', name: 'Chitra Discover', gender: 'F', yearOfBirth: 1992, verifiedIdentifiers: [{ type: 'MOBILE', value: `+91-${mobile}` }], unverifiedIdentifiers: [] } });
    await d.res.expect(202);
    await idle();
    expect(answerTo(d.requestId)!.body.patient.length).toBeGreaterThan(0);
    const i = fromAbdm('hip/link/care-context/init', { transactionId, abhaAddress: 'chitra@sbx', patient: [{ referenceNumber: 'x', careContexts: [{ referenceNumber: c.referenceNumber }], hiType: 'Prescription', count: 1 }] });
    await i.res.expect(202);
    await idle();
    const linkRef = answerTo(i.requestId)!.body.link.referenceNumber as string;
    const otp = sms.sent.filter((m) => m.to === mobile).at(-1)?.message.match(/^(\d{6}) /)?.[1];
    expect(otp).toMatch(/^\d{6}$/);
    expect((await contexts(p.body.id))[0].linkStatus).toBe('PENDING_VERIFICATION');
    const k = fromAbdm('hip/link/care-context/confirm', { confirmation: { linkRefNumber: linkRef, token: otp } });
    await k.res.expect(202);
    await idle();
    expect(answerTo(k.requestId)!.body.patient).toBeDefined();
    expect((await contexts(p.body.id))[0].linkStatus).toBe('LINKED');
  });

  let artefactId: string;
  let transactionId: string;
  const PAGES_EXPECTED = 3; // consultation, prescription, diagnostic report of Asha's linked visit

  it('8. a consent for Asha is granted: stored encrypted and acknowledged', async () => {
    const [c] = await contexts(ashaId);
    artefactId = randomUUID();
    const { requestId, res } = fromAbdm('consent/request/hip/notify', {
      notification: {
        status: 'GRANTED', consentId: artefactId, grantAcknowledgement: false, signature: 'c2lnbmF0dXJl',
        consentDetail: {
          schemaVersion: 'v3', consentId: artefactId, createdAt: '2030-05-15T01:00:00.000Z', patient: { id: 'asha.journey@sbx' },
          careContexts: [{ patientReference: 'asha.journey@sbx', careContextReference: c.referenceNumber }],
          purpose: { text: 'Care Management', code: 'CAREMGT', refUri: 'www.abc.com' }, hip: { id: HIP, name: 'Journey' }, hiu: { id: 'hiu-1', name: 'Dr. Kapoor Clinic' },
          consentManager: { id: 'sbx' }, requester: { name: 'Dr. Kapoor', identifier: { value: 'REG1', type: 'MH1001', system: 'https://www.sample.com' } },
          hiTypes: ['OPConsultation', 'Prescription', 'DiagnosticReport'],
          permission: { accessMode: 'VIEW', dateRange: { from: '2030-05-01T00:00:00.000Z', to: '2030-05-31T23:59:59.000Z' }, dataEraseAt: '2030-06-30T00:00:00.000Z', frequency: { unit: 'HOUR', value: 1, repeats: 0 } },
        },
      },
    });
    await res.expect(200);
    await idle();
    expect(answerTo(requestId)!.body).toMatchObject({ acknowledgement: { status: 'OK', consentId: artefactId } });
    const stored = await ctx.prisma.consent.findUniqueOrThrow({ where: { artefactId } });
    expect(stored).toMatchObject({ status: 'GRANTED', signature: 'UNVERIFIED', patientId: ashaId });
    expect(stored.detailEnc).not.toContain('Kapoor');
  });

  it('9. the HIU asks for the data: each record goes encrypted, matches its checksum, and is a FHIR bundle', async () => {
    transactionId = randomUUID();
    const { requestId, res } = fromAbdm('hip/health-information/request', {
      transactionId,
      hiRequest: {
        consent: { id: artefactId }, dateRange: { from: '2030-05-01T00:00:00.000Z', to: '2030-05-31T23:59:59.000Z' }, dataPushUrl: PUSH,
        keyMaterial: { cryptoAlg: 'ECDH', curve: 'Curve25519', dhPublicKey: { expiry: '2030-05-16T00:00:00.000Z', parameters: 'Ephemeral public key', keyValue: spki(hiuKeys.publicKey) }, nonce: hiuKeys.nonce },
      },
    });
    await res.expect(200);
    await idle();
    expect(answerTo(requestId)!.body).toMatchObject({ hiRequest: { transactionId, sessionStatus: 'ACKNOWLEDGED' } });
    const sent = mock.calls.filter((x) => x.url === PUSH && x.body.transactionId === transactionId);
    expect(sent).toHaveLength(PAGES_EXPECTED);
    for (const page of sent) {
      const e = page.body.entries[0];
      const plain = decrypt(e.content, hiuKeys, { publicKey: page.body.keyMaterial.dhPublicKey.keyValue, nonce: page.body.keyMaterial.nonce }).toString('utf8');
      expect(e.checksum).toBe(createHash('md5').update(plain).digest('hex'));
      expect(JSON.parse(plain)).toMatchObject({ resourceType: 'Bundle', type: 'document' });
      expect(e.content).not.toMatch(/Levothyroxine|Hypothyroidism/);
    }
    const t = await ctx.prisma.dataTransfer.findFirstOrThrow({ where: { transactionId } });
    expect(t).toMatchObject({ status: 'TRANSFERRED', pageCount: PAGES_EXPECTED, pagesSent: PAGES_EXPECTED });
  });

  it('10. the patient revokes: a second request is refused and nothing more is sent', async () => {
    const revoke = fromAbdm('consent/request/hip/notify', { notification: { status: 'REVOKED', consentId: artefactId, grantAcknowledgement: false } });
    await revoke.res.expect(200);
    await idle();
    const before = mock.calls.filter((x) => x.url === PUSH).length;
    const again = fromAbdm('hip/health-information/request', {
      transactionId: randomUUID(),
      hiRequest: {
        consent: { id: artefactId }, dateRange: { from: '2030-05-01T00:00:00.000Z', to: '2030-05-31T23:59:59.000Z' }, dataPushUrl: PUSH,
        keyMaterial: { cryptoAlg: 'ECDH', curve: 'Curve25519', dhPublicKey: { expiry: '2030-05-16T00:00:00.000Z', parameters: 'Ephemeral public key', keyValue: spki(hiuKeys.publicKey) }, nonce: hiuKeys.nonce },
      },
    });
    await again.res.expect(200);
    await idle();
    expect(answerTo(again.requestId)!.body.error.code).toBe('HIP-CONSENT-REVOKED');
    expect(mock.calls.filter((x) => x.url === PUSH).length).toBe(before);
  });

  it('11. the monitoring view shows the traffic, with no patient names or record content, and only to the right hospital', async () => {
    const snap = await call('get', '/api/v1/abdm/monitoring?hours=24', admin).expect(200);
    const text = JSON.stringify(snap.body);
    expect(text).not.toMatch(/Asha|Bharat|Chitra|Levothyroxine|Hypothyroidism|Salbutamol|asha\.journey|chitra@/);
    const other = await call('get', '/api/v1/abdm/monitoring?hours=24', otherAdmin).expect(200);
    expect(JSON.stringify(other.body)).not.toMatch(/IN2910000066/);
    await call('get', '/api/v1/abdm/monitoring?hours=24', tok.rec).expect(403);
  });

  it('12. another hospital cannot see this hospital\'s patients, care contexts, consents or documents', async () => {
    await call('get', `/api/v1/patients/${ashaId}/care-contexts`, otherAdmin).expect(404);
    await call('get', `/api/v1/patients/${ashaId}/abdm-consents`, otherAdmin).expect(404);
    await call('get', `/api/v1/admissions/${admissionId}`, otherAdmin).expect(404);
  });

  it('13. the audit trail records who did what, without record content', async () => {
    const rows = await ctx.prisma.auditLog.findMany({ select: { action: true, metadata: true } });
    const actions = new Set(rows.map((r) => r.action));
    for (const a of ['consent.received', 'transfer.requested', 'transfer.transferred']) expect(actions.has(a)).toBe(true);
    expect(JSON.stringify(rows)).not.toMatch(/Levothyroxine|Hypothyroidism|Penicillin/);
  });

  // `npm run fhir:validate` sets FHIR_DUMP_DIR; the official validator then runs on what the whole journey produced.
  (process.env.FHIR_DUMP_DIR ? it : it.skip)('14. writes every document of the journey for the official validator', async () => {
    mkdirSync(process.env.FHIR_DUMP_DIR!, { recursive: true });
    const rows = await ctx.prisma.fhirDocument.findMany({ where: { supersededAt: null }, select: { id: true, sourceType: true } });
    expect(rows.length).toBeGreaterThan(2);
    for (const r of rows) {
      const b = (await call('get', `/api/v1/fhir-documents/${r.id}`, tok.doc).expect(200)).body.bundle;
      writeFileSync(`${process.env.FHIR_DUMP_DIR}/journey-${r.sourceType}-${r.id.slice(0, 8)}.json`, JSON.stringify(b, null, 2));
    }
  });
});
