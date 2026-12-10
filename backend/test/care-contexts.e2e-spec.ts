import { JobsService } from '../src/jobs/jobs.service';
import { STRONG_PW, SUPER, TestCtx, bearer, bootstrap, tokensFor } from './helpers';

// Clock frozen at Wed 2030-05-15 07:30 IST (02:00 UTC).
const BASE_SLOT = Date.parse('2030-05-15T03:30:00.000Z');
const slotIso = (i: number) => new Date(BASE_SLOT + i * 15 * 60_000).toISOString();

type Ctx = {
  id: string; kind: string; sourceId: string; referenceNumber: string; display: string; isActive: boolean; linkStatus: string;
  records: { hiType: string; count: number }[]; problems: number; linkable: boolean; documents: { hiType: string; precheck: string }[];
};

describe('M2 step 8: care contexts (e2e)', () => {
  let ctx: TestCtx;
  let jobs: JobsService;
  let admin: string;
  let otherAdmin: string;
  let f1: string;
  let f2: string;
  const tok: Record<string, string> = {};
  const id: Record<string, string> = {};
  let slot = 0;
  let phone = 9800000000;

  const call = (method: 'get' | 'post' | 'put', path: string, token: string, body?: object) => {
    const r = ctx.http()[method](path).set(bearer(token));
    return body === undefined ? r : r.send(body);
  };
  const contexts = async (patient: string, token = tok.doc) => (await call('get', `/api/v1/patients/${patient}/care-contexts`, token).expect(200)).body.items as Ctx[];
  const summary = async () => (await call('get', `/api/v1/care-contexts/summary?facilityId=${f1}`, tok.doc).expect(200)).body;

  async function staff(key: string, role: string, facilityIds: () => string[] = () => [f1], code = 'tau-hospital', adminToken = () => admin) {
    const email = `${key}@${code}.test`;
    const r = await call('post', '/api/v1/users', adminToken(), { email, fullName: `Staff ${key}`, password: STRONG_PW, role, facilityIds: facilityIds() });
    expect(r.status).toBe(201);
    id[key] = r.body.id;
    tok[key] = (await tokensFor(ctx, email, STRONG_PW, code)).accessToken;
  }
  async function patient() {
    const p = await call('post', '/api/v1/patients', tok.rec, { fullName: `Context Patient ${phone}`, dateOfBirth: '1985-03-03', gender: 'FEMALE', phone: `+91${phone++}`, facilityId: f1 });
    expect(p.status).toBe(201);
    return p.body.id as string;
  }
  async function openEncounter(p: string) {
    const a = await call('post', '/api/v1/appointments', tok.rec, { patientId: p, doctorId: id.doc, facilityId: f1, startsAt: slotIso(slot++) });
    expect(a.status).toBe(201);
    await call('post', `/api/v1/appointments/${a.body.id}/check-in`, tok.rec, {}).expect(200);
    return (await call('post', '/api/v1/encounters', tok.doc, { appointmentId: a.body.id }).expect(201)).body.id as string;
  }

  beforeAll(async () => {
    ctx = await bootstrap();
    jobs = ctx.app.get(JobsService);
    const superToken = (await tokensFor(ctx, SUPER.email, SUPER.password)).accessToken;
    for (const code of ['tau-hospital', 'upsilon-hospital']) {
      await call('post', '/api/v1/tenants', superToken, { name: code, code, admin: { email: `admin@${code}.test`, fullName: 'Admin', password: STRONG_PW } }).expect(201);
    }
    admin = (await tokensFor(ctx, 'admin@tau-hospital.test', STRONG_PW, 'tau-hospital')).accessToken;
    otherAdmin = (await tokensFor(ctx, 'admin@upsilon-hospital.test', STRONG_PW, 'upsilon-hospital')).accessToken;
    f1 = (await call('post', '/api/v1/facilities', admin, { name: 'Main Campus', code: 'MAIN' })).body.id;
    f2 = (await call('post', '/api/v1/facilities', admin, { name: 'Branch', code: 'BR' })).body.id;
    for (const [k, r] of [['doc', 'DOCTOR'], ['rec', 'RECEPTIONIST'], ['lab1', 'LAB_STAFF'], ['lab2', 'LAB_STAFF']] as const) await staff(k, r);
    await staff('branchDoc', 'DOCTOR', () => [f2]);
    await staff('otherDoc', 'DOCTOR', () => [], 'upsilon-hospital', () => otherAdmin);
    await call('put', `/api/v1/doctors/${id.doc}/schedules`, admin, { facilityId: f1, entries: [{ dayOfWeek: 3, start: '09:00', end: '17:00', slotMinutes: 15 }] }).expect(200);
  });

  afterAll(async () => {
    await ctx.app.close();
  });

  it('opens a care context with the visit, and counts records only once they exist and pass their checks', async () => {
    const before = await summary();
    const p = await patient();
    const enc = await openEncounter(p);
    let [c] = await contexts(p);
    expect(c).toMatchObject({ kind: 'OPD', sourceId: enc, display: 'OPD visit on 15 May 2030, Main Campus', linkStatus: 'NOT_LINKED', isActive: true, records: [], linkable: false });
    expect(c!.referenceNumber).toMatch(/^[0-9a-f-]{36}$/);
    expect(c!.referenceNumber).not.toBe(enc); // opaque: not an internal id
    expect(await summary()).toEqual({ ...before, visits: before.visits + 1, withoutRecords: before.withoutRecords + 1 });

    await call('post', `/api/v1/encounters/${enc}/diagnoses`, tok.doc, { description: 'Pulmonary tuberculosis', type: 'PRIMARY', code: 'A15.0' }).expect(201);
    await call('post', `/api/v1/encounters/${enc}/prescriptions`, tok.doc, { items: [{ medicineName: 'Isoniazid 300 mg', dose: '1 tablet', frequency: 'OD', durationDays: 30, quantity: 30 }] }).expect(201);
    const order = (await call('post', '/api/v1/lab-orders', tok.doc, { encounterId: enc, tests: [{ testName: 'Sputum AFB' }] }).expect(201)).body.items[0].id;
    await call('post', `/api/v1/encounters/${enc}/complete`, tok.doc, {}).expect(200);
    // A lab report without a written conclusion fails the NRCeS pre-check: stored, but not a record of the visit.
    await call('post', `/api/v1/lab-orders/${order}/collect-sample`, tok.lab1, {}).expect(200);
    await call('post', `/api/v1/lab-orders/${order}/start-processing`, tok.lab1, {}).expect(200);
    await call('post', `/api/v1/lab-orders/${order}/result`, tok.lab1, { value: 'Positive' }).expect(201);
    await call('post', `/api/v1/lab-orders/${order}/approve`, tok.lab2, {}).expect(200);
    await jobs.idle();

    [c] = await contexts(p);
    expect(c!.records.sort((a, b) => a.hiType.localeCompare(b.hiType))).toEqual([{ hiType: 'OPConsultation', count: 1 }, { hiType: 'Prescription', count: 1 }]);
    expect(c!.problems).toBe(1);
    expect(c!.linkable).toBe(true);
    expect(c!.documents.map((d) => d.hiType).sort()).toEqual(['DiagnosticReport', 'OPConsultation', 'Prescription']);
    expect(JSON.stringify(c)).not.toMatch(/\b(tuberculosis|Isoniazid|AFB|Positive)\b/i); // nothing clinical in a care context
    expect(await summary()).toEqual({ ...before, visits: before.visits + 1, withRecords: before.withRecords + 1, notFindableElsewhere: before.notFindableElsewhere + 1 });
  });

  it('gives each admission its own care context, and drops one cancelled as an error', async () => {
    const p = await patient();
    const keep = (await call('post', '/api/v1/admissions', tok.rec, { patientId: p, facilityId: f1, attendingDoctorId: id.doc, reason: 'Observation' }).expect(201)).body.id;
    await call('put', `/api/v1/admissions/${keep}/discharge-summary`, tok.doc, { finalDiagnosis: 'Dengue fever', hospitalCourse: 'Fluids', disposition: 'ROUTINE', conditionAtDischarge: 'RECOVERED' }).expect(200);
    await call('post', `/api/v1/admissions/${keep}/discharge`, tok.doc, {}).expect(200);
    const wrong = (await call('post', '/api/v1/admissions', tok.rec, { patientId: p, facilityId: f1, attendingDoctorId: id.doc, reason: 'Observation' }).expect(201)).body.id;
    await call('post', `/api/v1/admissions/${wrong}/cancel`, tok.rec, { reason: 'Wrong patient selected' }).expect(200);
    await jobs.idle();

    const list = await contexts(p);
    const kept = list.find((c) => c.sourceId === keep)!;
    const dropped = list.find((c) => c.sourceId === wrong)!;
    expect(kept).toMatchObject({ kind: 'IPD', display: 'Admission on 15 May 2030, Main Campus', isActive: true, linkable: true, records: [{ hiType: 'DischargeSummary', count: 1 }] });
    expect(dropped).toMatchObject({ kind: 'IPD', isActive: false, linkable: false, records: [] });
    expect(JSON.stringify(kept)).not.toMatch(/dengue/i);
  });

  it('is visible to clinical and ABHA desk staff of the facility only', async () => {
    const p = await patient();
    await openEncounter(p);
    expect(await contexts(p, tok.rec)).toHaveLength(1); // receptionist: ABHA desk
    await call('get', `/api/v1/patients/${p}/care-contexts`, tok.lab1).expect(403);
    expect(await contexts(p, tok.branchDoc)).toEqual([]);
    await call('get', `/api/v1/patients/${p}/care-contexts`, tok.otherDoc).expect(404);
    await call('get', `/api/v1/care-contexts/summary?facilityId=${f1}`, tok.branchDoc).expect(403);
    await call('get', `/api/v1/care-contexts/summary?facilityId=${f1}`, tok.otherDoc).expect(404);
    // One care context per visit, however many times it is looked up or records are generated.
    expect(await ctx.prisma.careContext.count({ where: { patientId: p } })).toBe(1);
  });
});
