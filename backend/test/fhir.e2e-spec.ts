import { JobsService } from '../src/jobs/jobs.service';
import { STRONG_PW, SUPER, TestCtx, bearer, bootstrap, tokensFor } from './helpers';

// Clock frozen at Wed 2030-05-15 07:30 IST (02:00 UTC).
const BASE_SLOT = Date.parse('2030-05-15T03:30:00.000Z');
const slotIso = (i: number) => new Date(BASE_SLOT + i * 15 * 60_000).toISOString();

type Doc = { id: string; sourceType: string; sourceId: string; profile: string; version: number; precheck: string; precheckIssues: { message: string }[]; validation: string; supersededAt: string | null; withdrawnReason: string | null };

describe('M2 step 7: FHIR documents (e2e)', () => {
  let ctx: TestCtx;
  let jobs: JobsService;
  let admin: string;
  let otherAdmin: string;
  let f1: string;
  let f2: string;
  const tok: Record<string, string> = {};
  const id: Record<string, string> = {};
  let slot = 0;
  let phone = 9700000000;

  const call = (method: 'get' | 'post' | 'put' | 'patch' | 'delete', path: string, token: string, body?: object) => {
    const r = ctx.http()[method](path).set(bearer(token));
    return body === undefined ? r : r.send(body);
  };
  const docs = async (sourceType: string, sourceId: string, token = tok.doc) =>
    (await call('get', `/api/v1/fhir-documents?sourceType=${sourceType}&sourceId=${sourceId}`, token).expect(200)).body.items as Doc[];
  const current = async (sourceType: string, sourceId: string) => (await docs(sourceType, sourceId)).find((d) => !d.supersededAt);

  async function staff(key: string, role: string, facilityIds: () => string[] = () => [f1], code = 'rho-hospital', adminToken = () => admin) {
    const email = `${key}@${code}.test`;
    const r = await call('post', '/api/v1/users', adminToken(), { email, fullName: `Staff ${key}`, password: STRONG_PW, role, facilityIds: facilityIds() });
    expect(r.status).toBe(201);
    id[key] = r.body.id;
    tok[key] = (await tokensFor(ctx, email, STRONG_PW, code)).accessToken;
  }
  async function openEncounter(name = `FHIR Patient ${phone}`) {
    const p = await call('post', '/api/v1/patients', tok.rec, { fullName: name, dateOfBirth: '1975-08-21', gender: 'MALE', phone: `+91${phone++}`, facilityId: f1 });
    expect(p.status).toBe(201);
    const a = await call('post', '/api/v1/appointments', tok.rec, { patientId: p.body.id, doctorId: id.doc, facilityId: f1, startsAt: slotIso(slot++) });
    expect(a.status).toBe(201);
    await call('post', `/api/v1/appointments/${a.body.id}/check-in`, tok.rec, {}).expect(200);
    const enc = (await call('post', '/api/v1/encounters', tok.doc, { appointmentId: a.body.id }).expect(201)).body.id as string;
    return { enc, patient: p.body.id as string };
  }
  const rxItem = { medicineName: 'Paracetamol 500 mg', dose: '1 tablet', frequency: 'TID', durationDays: 3, quantity: 9, route: 'ORAL', timing: 'AFTER_FOOD' };

  beforeAll(async () => {
    ctx = await bootstrap();
    jobs = ctx.app.get(JobsService);
    const superToken = (await tokensFor(ctx, SUPER.email, SUPER.password)).accessToken;
    for (const code of ['rho-hospital', 'sigma-hospital']) {
      await call('post', '/api/v1/tenants', superToken, { name: code, code, admin: { email: `admin@${code}.test`, fullName: 'Admin', password: STRONG_PW } }).expect(201);
    }
    admin = (await tokensFor(ctx, 'admin@rho-hospital.test', STRONG_PW, 'rho-hospital')).accessToken;
    otherAdmin = (await tokensFor(ctx, 'admin@sigma-hospital.test', STRONG_PW, 'sigma-hospital')).accessToken;
    f1 = (await call('post', '/api/v1/facilities', admin, { name: 'Main', code: 'MAIN' })).body.id;
    f2 = (await call('post', '/api/v1/facilities', admin, { name: 'Branch', code: 'BR' })).body.id;
    for (const [k, r] of [['doc', 'DOCTOR'], ['nurse', 'NURSE'], ['rec', 'RECEPTIONIST'], ['lab1', 'LAB_STAFF'], ['lab2', 'LAB_STAFF']] as const) await staff(k, r);
    await staff('branchDoc', 'DOCTOR', () => [f2]);
    await staff('otherDoc', 'DOCTOR', () => [], 'sigma-hospital', () => otherAdmin);
    await call('put', `/api/v1/users/${id.doc}/practitioner`, admin, { qualification: 'MBBS, MD', registrationNumber: 'KMC-998877', registrationCouncil: 'Karnataka Medical Council' }).expect(200);
    await call('put', `/api/v1/doctors/${id.doc}/schedules`, admin, { facilityId: f1, entries: [{ dayOfWeek: 3, start: '09:00', end: '17:00', slotMinutes: 15 }] }).expect(200);
  });

  afterAll(async () => {
    await ctx.app.close();
  });

  it('generates an encrypted OPConsultRecord when the visit is completed, and a PrescriptionRecord when a prescription is issued', async () => {
    const { enc, patient } = await openEncounter('Ravi Fhir Kumar');
    await call('post', `/api/v1/patients/${patient}/allergies`, tok.doc, { substance: 'Penicillin', category: 'MEDICATION', reaction: 'Hives', severity: 'SEVERE', criticality: 'HIGH' }).expect(201);
    await call('put', `/api/v1/encounters/${enc}/consultation`, tok.doc, { chiefComplaints: [{ complaint: 'Fever', duration: '3 days' }], examination: 'Throat congested' }).expect(200);
    await call('post', `/api/v1/encounters/${enc}/vitals`, tok.nurse, { systolic: 118, diastolic: 76, pulse: 90, weightKg: 70, heightCm: 172 }).expect(201);
    await call('post', `/api/v1/encounters/${enc}/diagnoses`, tok.doc, { description: 'Viral fever', type: 'PRIMARY', code: 'B34.9' }).expect(201);
    const rx = (await call('post', `/api/v1/encounters/${enc}/prescriptions`, tok.doc, { items: [rxItem], advice: 'Fluids' }).expect(201)).body.id as string;
    await jobs.idle();
    expect(await current('ENCOUNTER', enc)).toBeUndefined(); // not completed yet: nothing to share
    const rxDoc = (await current('PRESCRIPTION', rx))!;
    expect(rxDoc).toMatchObject({ profile: 'PrescriptionRecord', version: 1, precheck: 'PASSED', validation: 'NOT_RUN' });

    await call('post', `/api/v1/encounters/${enc}/complete`, tok.doc, {}).expect(200);
    await jobs.idle();
    const doc = (await current('ENCOUNTER', enc))!;
    expect(doc).toMatchObject({ profile: 'OPConsultRecord', version: 1, precheck: 'PASSED', validation: 'NOT_RUN' });
    expect(doc.precheckIssues.filter((i: any) => i.severity === 'error')).toEqual([]);

    const got = await call('get', `/api/v1/fhir-documents/${doc.id}`, tok.doc).expect(200);
    const bundle = got.body.bundle;
    expect(bundle).toMatchObject({ resourceType: 'Bundle', type: 'document', meta: { profile: ['https://nrces.in/ndhm/fhir/r4/StructureDefinition/DocumentBundle'] } });
    const comp = bundle.entry[0].resource;
    expect(comp.meta.profile).toEqual(['https://nrces.in/ndhm/fhir/r4/StructureDefinition/OPConsultRecord']);
    const byType = (t: string) => bundle.entry.map((e: any) => e.resource).filter((r: any) => r.resourceType === t);
    expect(byType('Patient')[0]).toMatchObject({ name: [{ text: 'Ravi Fhir Kumar' }], identifier: [{ system: 'urn:hms:rho-hospital:uhid' }] });
    expect(byType('Practitioner')[0].identifier[0]).toMatchObject({ value: 'KMC-998877', type: { coding: [{ code: 'MD' }] } });
    expect(byType('AllergyIntolerance')[0]).toMatchObject({ criticality: 'high', code: { text: 'Penicillin' } });
    expect(byType('Condition').find((c: any) => c.code.text === 'Viral fever').code.coding[0]).toEqual({ system: 'http://hl7.org/fhir/sid/icd-10', code: 'B34.9', display: 'Viral fever' });
    expect(byType('MedicationRequest')).toHaveLength(1);
    expect(got.body).not.toHaveProperty('contentEnc');

    // Stored encrypted: no patient data in the row.
    const row = await ctx.prisma.fhirDocument.findUniqueOrThrow({ where: { id: doc.id } });
    expect(row.contentEnc.startsWith('v1.')).toBe(true);
    expect(row.contentEnc).not.toContain('Ravi');
    expect(row.contentEnc).not.toContain('Penicillin');
    const audit = await ctx.prisma.auditLog.findMany({ where: { resourceId: doc.id }, select: { action: true } });
    expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(['fhir.generate', 'fhir.read']));
  });

  it('creates a new version only when the record changes, and withdraws documents of records that stop being final', async () => {
    const { enc } = await openEncounter();
    const dx = (await call('post', `/api/v1/encounters/${enc}/diagnoses`, tok.doc, { description: 'Gastritis', type: 'PRIMARY' }).expect(201)).body.id;
    const rx = (await call('post', `/api/v1/encounters/${enc}/prescriptions`, tok.doc, { items: [rxItem] }).expect(201)).body.id;
    await call('post', `/api/v1/encounters/${enc}/complete`, tok.doc, {}).expect(200);
    await jobs.idle();
    const v1 = (await current('ENCOUNTER', enc))!;

    // Asking again without a change returns the same document.
    const again = await call('post', '/api/v1/fhir-documents/generate', tok.doc, { sourceType: 'ENCOUNTER', sourceId: enc }).expect(201);
    expect(again.body).toMatchObject({ id: v1.id, version: 1 });

    await call('post', `/api/v1/diagnoses/${dx}/amend`, tok.doc, { description: 'Acute gastritis', reason: 'More precise' }).expect(201);
    await jobs.idle();
    const all = await docs('ENCOUNTER', enc);
    expect(all.map((d) => [d.version, !!d.supersededAt])).toEqual([[2, false], [1, true]]);

    // A cancelled prescription's document is withdrawn, with the reason kept.
    await call('post', `/api/v1/prescriptions/${rx}/cancel`, tok.doc, { reason: 'Wrong patient' }).expect(200);
    await jobs.idle();
    const rxDocs = await docs('PRESCRIPTION', rx);
    expect(rxDocs).toHaveLength(1);
    expect(rxDocs[0]).toMatchObject({ withdrawnReason: 'The prescription was cancelled' });
    expect(rxDocs[0]!.supersededAt).toBeTruthy();
    const refused = await call('post', '/api/v1/fhir-documents/generate', tok.doc, { sourceType: 'PRESCRIPTION', sourceId: rx }).expect(409);
    expect(refused.body.message).toBe('No document: The prescription was cancelled');
  });

  it('reports lab reports that miss what the NRCeS profile requires, and regenerates after re-approval', async () => {
    const { enc } = await openEncounter();
    const order = (await call('post', '/api/v1/lab-orders', tok.doc, { encounterId: enc, tests: [{ testName: 'Haemoglobin', testCode: '718-7' }] }).expect(201)).body.items[0].id;
    await call('post', `/api/v1/lab-orders/${order}/collect-sample`, tok.lab1, {}).expect(200);
    await call('post', `/api/v1/lab-orders/${order}/start-processing`, tok.lab1, {}).expect(200);
    await call('post', `/api/v1/lab-orders/${order}/result`, tok.lab1, { components: [{ name: 'Haemoglobin', code: '718-7', value: '9.1', unit: 'g/dL', flag: 'LOW' }] }).expect(201);
    await jobs.idle();
    expect(await current('LAB_ORDER', order)).toBeUndefined(); // not approved
    await call('post', `/api/v1/lab-orders/${order}/approve`, tok.lab2, {}).expect(200);
    await jobs.idle();
    const v1 = (await current('LAB_ORDER', order))!;
    expect(v1).toMatchObject({ profile: 'DiagnosticReportRecord', precheck: 'FAILED' });
    expect(v1.precheckIssues.map((i) => i.message)).toContain('DiagnosticReport.conclusion is required (DiagnosticReportLab)');

    await call('post', `/api/v1/lab-orders/${order}/amend-result`, tok.lab1, {
      components: [{ name: 'Haemoglobin', code: '718-7', value: '9.1', unit: 'g/dL', flag: 'LOW' }], conclusion: 'Anaemia', reason: 'Add the report text',
    }).expect(200);
    await jobs.idle();
    expect(await current('LAB_ORDER', order)).toBeUndefined(); // withdrawn while awaiting approval
    await call('post', `/api/v1/lab-orders/${order}/approve`, tok.lab2, {}).expect(200);
    await jobs.idle();
    const v2 = (await current('LAB_ORDER', order))!;
    expect(v2).toMatchObject({ version: 2, precheck: 'PASSED' });
    const bundle = (await call('get', `/api/v1/fhir-documents/${v2.id}`, tok.doc).expect(200)).body.bundle;
    const report = bundle.entry.map((e: any) => e.resource).find((r: any) => r.resourceType === 'DiagnosticReport');
    expect(report).toMatchObject({ status: 'amended', conclusion: 'Anaemia', code: { coding: [{ system: 'http://loinc.org', code: '718-7' }] } });
  });

  it('generates a DischargeSummaryRecord on discharge and a new version on amendment', async () => {
    const p = await call('post', '/api/v1/patients', tok.rec, { fullName: 'Inpatient Fhir', dateOfBirth: '1960-01-01', gender: 'FEMALE', phone: `+91${phone++}`, facilityId: f1 });
    const adm = (await call('post', '/api/v1/admissions', tok.rec, { patientId: p.body.id, facilityId: f1, attendingDoctorId: id.doc, reason: 'Pneumonia' }).expect(201)).body.id;
    await call('put', `/api/v1/admissions/${adm}/discharge-summary`, tok.doc, {
      finalDiagnosis: 'Community-acquired pneumonia', hospitalCourse: 'IV antibiotics', disposition: 'ROUTINE', conditionAtDischarge: 'IMPROVED',
      medications: [{ medicineName: 'Cefuroxime 500 mg', dose: '1 tablet', frequency: 'BD', durationDays: 5, route: 'ORAL' }],
    }).expect(200);
    await jobs.idle();
    expect(await current('DISCHARGE_SUMMARY', adm)).toBeUndefined(); // a draft is not shared
    const sid = (await call('post', `/api/v1/admissions/${adm}/discharge`, tok.doc, {}).expect(200)).body.summary.id;
    await jobs.idle();
    expect(await current('DISCHARGE_SUMMARY', adm)).toMatchObject({ profile: 'DischargeSummaryRecord', version: 1, precheck: 'PASSED' });
    await call('post', `/api/v1/discharge-summaries/${sid}/amend`, tok.doc, { advice: 'Steam inhalation', reason: 'Advice added' }).expect(201);
    await jobs.idle();
    expect((await docs('DISCHARGE_SUMMARY', adm)).map((d) => [d.version, !!d.supersededAt])).toEqual([[2, false], [1, true]]);
  });

  it('keeps documents to clinical staff of the hospital and facility', async () => {
    const { enc, patient } = await openEncounter();
    await call('post', `/api/v1/encounters/${enc}/diagnoses`, tok.doc, { description: 'Migraine', type: 'PRIMARY' }).expect(201);
    await call('post', `/api/v1/encounters/${enc}/complete`, tok.doc, {}).expect(200);
    await jobs.idle();
    const doc = (await current('ENCOUNTER', enc))!;
    await call('get', `/api/v1/fhir-documents?patientId=${patient}`, tok.rec).expect(403);
    await call('get', `/api/v1/fhir-documents/${doc.id}`, tok.rec).expect(403);
    await call('get', `/api/v1/fhir-documents/${doc.id}`, tok.branchDoc).expect(404);
    await call('get', `/api/v1/fhir-documents/${doc.id}`, tok.otherDoc).expect(404);
    expect((await call('get', `/api/v1/fhir-documents?patientId=${patient}`, tok.branchDoc).expect(200)).body.items).toEqual([]);
    await call('post', '/api/v1/fhir-documents/generate', tok.otherDoc, { sourceType: 'ENCOUNTER', sourceId: enc }).expect(404);
    await call('get', '/api/v1/fhir-documents', tok.doc).expect(404); // a patient or record must be named
    const listed = await call('get', `/api/v1/fhir-documents?patientId=${patient}`, tok.nurse).expect(200);
    expect(listed.body).toMatchObject({ validator: { configured: false }, precheckRules: expect.stringContaining('ndhm.in#6.5.0') });
    expect(listed.body.items[0]).not.toHaveProperty('contentEnc');
  });
});
