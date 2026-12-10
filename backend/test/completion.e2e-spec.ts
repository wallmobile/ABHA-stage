import { STRONG_PW, SUPER, TestCtx, bearer, bootstrap, tokensFor } from './helpers';

// Clock frozen at Wed 2030-05-15 07:30 IST (02:00 UTC).
const BASE_SLOT = Date.parse('2030-05-15T03:30:00.000Z');
const slotIso = (i: number) => new Date(BASE_SLOT + i * 15 * 60_000).toISOString();

describe('M2 step 5: consultation completion (e2e)', () => {
  let ctx: TestCtx;
  let admin: string;
  let otherAdmin: string;
  let f1: string;
  let f2: string;
  const tok: Record<string, string> = {};
  const id: Record<string, string> = {};
  let slot = 0;
  let phone = 9500000000;

  const call = (method: 'get' | 'post' | 'put' | 'patch', path: string, token: string, body?: object) => {
    const r = ctx.http()[method](path).set(bearer(token));
    return body === undefined ? r : r.send(body);
  };

  async function staff(key: string, role: string, code = 'nu-hospital', adminToken = () => admin) {
    const email = `${key}@${code}.test`;
    const r = await call('post', '/api/v1/users', adminToken(), { email, fullName: `Staff ${key}`, password: STRONG_PW, role, facilityIds: key.startsWith('other') ? [] : [f1] });
    expect(r.status).toBe(201);
    id[key] = r.body.id;
    tok[key] = (await tokensFor(ctx, email, STRONG_PW, code)).accessToken;
  }

  async function checkedIn(doctor = 'doc') {
    const p = await call('post', '/api/v1/patients', tok.rec, { fullName: `Completion Patient ${phone}`, dateOfBirth: '1990-05-16', gender: 'MALE', phone: `+91${phone++}`, facilityId: f1 });
    expect(p.status).toBe(201);
    const a = await call('post', '/api/v1/appointments', tok.rec, { patientId: p.body.id, doctorId: id[doctor], facilityId: f1, startsAt: slotIso(slot++) });
    expect(a.status).toBe(201);
    await call('post', `/api/v1/appointments/${a.body.id}/check-in`, tok.rec, {}).expect(200);
    return a.body.id as string;
  }
  const codes = (list: { code: string }[]) => list.map((x) => x.code).sort();

  beforeAll(async () => {
    ctx = await bootstrap();
    const superToken = (await tokensFor(ctx, SUPER.email, SUPER.password)).accessToken;
    for (const code of ['nu-hospital', 'xi-hospital']) {
      await call('post', '/api/v1/tenants', superToken, { name: code, code, admin: { email: `admin@${code}.test`, fullName: 'Admin', password: STRONG_PW } }).expect(201);
    }
    admin = (await tokensFor(ctx, 'admin@nu-hospital.test', STRONG_PW, 'nu-hospital')).accessToken;
    otherAdmin = (await tokensFor(ctx, 'admin@xi-hospital.test', STRONG_PW, 'xi-hospital')).accessToken;
    f1 = (await call('post', '/api/v1/facilities', admin, { name: 'Main', code: 'MAIN' })).body.id;
    f2 = (await call('post', '/api/v1/facilities', admin, { name: 'Branch', code: 'BR' })).body.id;
    for (const [k, r] of [['doc', 'DOCTOR'], ['doc2', 'DOCTOR'], ['rec', 'RECEPTIONIST']]) await staff(k, r);
    await call('put', `/api/v1/doctors/${id.doc}/schedules`, admin, { facilityId: f1, entries: [{ dayOfWeek: 3, start: '09:00', end: '17:00', slotMinutes: 15 }] }).expect(200);
  });

  afterAll(async () => {
    await ctx.app.close();
  });

  it('lets admins manage departments; staff can read active ones; tenants are separate', async () => {
    const created = await call('post', '/api/v1/departments', admin, { facilityId: f1, name: ' General Medicine ' }).expect(201);
    expect(created.body).toMatchObject({ name: 'General Medicine', isActive: true, facilityId: f1 });
    await call('post', '/api/v1/departments', admin, { facilityId: f1, name: 'General Medicine' }).expect(409);
    await call('post', '/api/v1/departments', admin, { facilityId: f2, name: 'General Medicine' }).expect(201); // same name, other facility
    await call('post', '/api/v1/departments', tok.rec, { facilityId: f1, name: 'Sneaky' }).expect(403);
    await call('post', '/api/v1/departments', admin, { facilityId: f1, name: 'x' }).expect(400);
    await call('post', '/api/v1/departments', otherAdmin, { facilityId: f1, name: 'Foreign' }).expect(404);

    const old = (await call('post', '/api/v1/departments', admin, { facilityId: f1, name: 'Old Clinic' }).expect(201)).body.id;
    expect((await call('get', `/api/v1/departments?facilityId=${f1}`, tok.rec).expect(200)).body.items.map((d: { name: string }) => d.name)).toEqual(['General Medicine', 'Old Clinic']);
    await call('patch', `/api/v1/departments/${old}`, tok.rec, { isActive: false }).expect(403);
    await call('patch', `/api/v1/departments/${old}`, otherAdmin, { isActive: false }).expect(404);
    await call('patch', `/api/v1/departments/${old}`, admin, { isActive: false }).expect(200);
    expect((await call('get', `/api/v1/departments?facilityId=${f1}`, tok.rec)).body.items.map((d: { name: string }) => d.name)).toEqual(['General Medicine']);
    expect((await call('get', `/api/v1/departments?facilityId=${f1}&includeInactive=true`, admin)).body.items).toHaveLength(2);
    await call('get', `/api/v1/departments?facilityId=${f1}`, otherAdmin).expect(404);
  });

  it('records the department at the start, rejecting inactive or foreign-facility ones', async () => {
    const depts = (await call('get', `/api/v1/departments?facilityId=${f1}&includeInactive=true`, admin)).body.items as { id: string; name: string; isActive: boolean }[];
    const gm = depts.find((d) => d.name === 'General Medicine')!.id;
    const inactive = depts.find((d) => !d.isActive)!.id;
    const branch = (await call('get', `/api/v1/departments?facilityId=${f2}`, admin)).body.items[0].id;

    const appt = await checkedIn();
    await call('post', '/api/v1/encounters', tok.doc, { appointmentId: appt, departmentId: inactive }).expect(400);
    await call('post', '/api/v1/encounters', tok.doc, { appointmentId: appt, departmentId: branch }).expect(400);
    const enc = await call('post', '/api/v1/encounters', tok.doc, { appointmentId: appt, departmentId: gm }).expect(201);
    expect(enc.body.departmentId).toBe(gm);
    const got = await call('get', `/api/v1/encounters/${enc.body.id}`, tok.doc).expect(200);
    expect(got.body.department).toEqual({ id: gm, name: 'General Medicine' });
  });

  it('keeps starting without a department working as before', async () => {
    const enc = await call('post', '/api/v1/encounters', tok.doc, { appointmentId: await checkedIn() }).expect(201);
    expect(enc.body.departmentId).toBeNull();
  });

  it('stores a diagnosis coding system only with a code, and keeps it through amendments', async () => {
    const enc = (await call('post', '/api/v1/encounters', tok.doc, { appointmentId: await checkedIn() }).expect(201)).body.id;
    await call('post', `/api/v1/encounters/${enc}/diagnoses`, tok.doc, { description: 'Fever', type: 'PRIMARY', codingSystem: 'ICD10' }).expect(400);
    await call('post', `/api/v1/encounters/${enc}/diagnoses`, tok.doc, { description: 'Fever', type: 'PRIMARY', code: 'R50.9', codingSystem: 'MADE_UP' }).expect(400);
    const d = await call('post', `/api/v1/encounters/${enc}/diagnoses`, tok.doc, { description: 'Fever', type: 'PRIMARY', code: 'R50.9', codingSystem: 'ICD10' }).expect(201);
    expect(d.body).toMatchObject({ code: 'R50.9', codingSystem: 'ICD10' });
    const amended = await call('post', `/api/v1/diagnoses/${d.body.id}/amend`, tok.doc, { description: 'Fever, unspecified', reason: 'More precise wording' }).expect(201);
    expect(amended.body).toMatchObject({ code: 'R50.9', codingSystem: 'ICD10' });
    const noSystem = await call('post', `/api/v1/encounters/${enc}/diagnoses`, tok.doc, { description: 'Headache', type: 'SECONDARY', code: 'R51' }).expect(201);
    expect(noSystem.body.codingSystem).toBe('ICD10'); // codes are ICD-10-shaped, so that is the default
    const plain = await call('post', `/api/v1/encounters/${enc}/diagnoses`, tok.doc, { description: 'Cough', type: 'SECONDARY' }).expect(201);
    expect(plain.body.codingSystem).toBeNull();
    await call('post', `/api/v1/diagnoses/${plain.body.id}/amend`, tok.doc, { codingSystem: 'SNOMED_CT', reason: 'Add the system' }).expect(400); // still no code
  });

  it('reports blockers and warnings, and completion follows the same rules', async () => {
    const enc = (await call('post', '/api/v1/encounters', tok.doc, { appointmentId: await checkedIn() }).expect(201)).body.id;
    const check = () => call('get', `/api/v1/encounters/${enc}/completion-check`, tok.doc).expect(200).then((r) => r.body);

    let c = await check();
    expect(c.ready).toBe(false);
    expect(codes(c.blockers)).toEqual(['NO_DIAGNOSIS']);
    expect(codes(c.warnings)).toEqual(['NO_CHIEF_COMPLAINT', 'NO_DEPARTMENT', 'NO_EXAMINATION', 'NO_VITALS']);
    await call('post', `/api/v1/encounters/${enc}/complete`, tok.doc, {}).expect(409);

    await call('post', `/api/v1/encounters/${enc}/diagnoses`, tok.doc, { description: 'Viral fever', type: 'PRIMARY' }).expect(201);
    const draft = await call('post', `/api/v1/encounters/${enc}/prescriptions`, tok.doc, { draft: true, items: [{ medicineName: 'Paracetamol', dose: '1 tablet', frequency: 'TID', durationDays: 3, quantity: 9 }] }).expect(201);
    c = await check();
    expect(codes(c.blockers)).toEqual(['DRAFT_PRESCRIPTION']);
    expect(codes(c.warnings)).toContain('UNCODED_DIAGNOSIS');
    const refused = await call('post', `/api/v1/encounters/${enc}/complete`, tok.doc, {}).expect(409);
    expect(refused.body.message).toMatch(/draft prescription/);
    await call('delete' as 'get', `/api/v1/prescriptions/${draft.body.id}/draft`, tok.doc).expect(204);

    await call('post', `/api/v1/encounters/${enc}/vitals`, tok.doc, { pulse: 80 }).expect(201);
    await call('post', `/api/v1/encounters/${enc}/lab-orders`.replace('/encounters/' + enc + '/lab-orders', '/lab-orders'), tok.doc, { encounterId: enc, tests: [{ testName: 'CBC' }] }).expect(201);
    await call('put', `/api/v1/encounters/${enc}/consultation`, tok.doc, { chiefComplaints: [{ complaint: 'Fever', duration: '2 days' }], examination: 'Throat congested' }).expect(200);
    c = await check();
    expect(c.ready).toBe(true);
    expect(c.blockers).toEqual([]);
    expect(codes(c.warnings)).toEqual(['NO_DEPARTMENT', 'PENDING_INVESTIGATIONS', 'UNCODED_DIAGNOSIS']);

    await call('get', `/api/v1/encounters/${enc}/completion-check`, tok.doc2).expect(403); // not this doctor's encounter
    await call('get', `/api/v1/encounters/${enc}/completion-check`, tok.rec).expect(403);

    const dept = (await call('get', `/api/v1/departments?facilityId=${f1}`, admin)).body.items[0].id;
    await call('post', `/api/v1/encounters/${enc}/complete`, tok.doc, { departmentId: '00000000-0000-4000-8000-000000000000' }).expect(400);
    const done = await call('post', `/api/v1/encounters/${enc}/complete`, tok.doc, { departmentId: dept }).expect(200);
    expect(done.body).toMatchObject({ status: 'COMPLETED', departmentId: dept });
    expect(codes(done.body.warnings)).toEqual(['PENDING_INVESTIGATIONS', 'UNCODED_DIAGNOSIS']);
    await call('get', `/api/v1/encounters/${enc}/completion-check`, tok.doc).expect(409); // closed
  });

  it('judges "follow-up in the past" by the facility\'s calendar day, not UTC', async () => {
    const enc = (await call('post', '/api/v1/encounters', tok.doc, { appointmentId: await checkedIn() }).expect(201)).body.id;
    await call('post', `/api/v1/encounters/${enc}/diagnoses`, tok.doc, { description: 'Viral fever', type: 'PRIMARY' }).expect(201);
    const real = ctx.clock.current;
    try {
      // 01:30 on 15 May in India is still 14 May in UTC.
      ctx.clock.current = new Date('2030-05-14T20:00:00.000Z');
      await call('post', `/api/v1/encounters/${enc}/complete`, tok.doc, { followUpDate: '2030-05-14' }).expect(400);
      const ok = await call('post', `/api/v1/encounters/${enc}/complete`, tok.doc, { followUpDate: '2030-05-15' }).expect(200);
      expect(ok.body.followUpDate).toContain('2030-05-15');
    } finally {
      ctx.clock.current = real;
    }
  });
});
