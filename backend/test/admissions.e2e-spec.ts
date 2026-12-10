import { STRONG_PW, SUPER, TestCtx, bearer, bootstrap, tokensFor } from './helpers';

// Clock frozen at Wed 2030-05-15 07:30 IST (02:00 UTC).
const NOW = Date.parse('2030-05-15T02:00:00.000Z');

describe('M2 step 6: admission and discharge (e2e)', () => {
  let ctx: TestCtx;
  let admin: string;
  let otherAdmin: string;
  let f1: string;
  let f2: string;
  let dept: string;
  const tok: Record<string, string> = {};
  const id: Record<string, string> = {};
  let phone = 9600000000;

  const call = (method: 'get' | 'post' | 'put' | 'patch' | 'delete', path: string, token: string, body?: object) => {
    const r = ctx.http()[method](path).set(bearer(token));
    return body === undefined ? r : r.send(body);
  };
  const pdf = (sid: string, token: string) =>
    ctx.http().get(`/api/v1/discharge-summaries/${sid}/pdf`).set(bearer(token)).buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });

  async function staff(key: string, role: string, facilityIds: () => string[] = () => [f1], code = 'omicron-hospital', adminToken = () => admin) {
    const email = `${key}@${code}.test`;
    const r = await call('post', '/api/v1/users', adminToken(), { email, fullName: `Staff ${key}`, password: STRONG_PW, role, facilityIds: facilityIds() });
    expect(r.status).toBe(201);
    id[key] = r.body.id;
    tok[key] = (await tokensFor(ctx, email, STRONG_PW, code)).accessToken;
  }
  async function patient(name = `Inpatient ${phone}`) {
    const p = await call('post', '/api/v1/patients', tok.rec, { fullName: name, dateOfBirth: '1970-01-20', gender: 'FEMALE', phone: `+91${phone++}`, facilityId: f1 });
    expect(p.status).toBe(201);
    return p.body.id as string;
  }
  const admit = (patientId: string, extra: object = {}, token = tok.rec) =>
    call('post', '/api/v1/admissions', token, { patientId, facilityId: f1, attendingDoctorId: id.doc, reason: 'Community-acquired pneumonia', ...extra });
  const complete = {
    presentingComplaints: 'Fever and cough for 5 days',
    finalDiagnosis: 'Community-acquired pneumonia, right lower lobe',
    hospitalCourse: 'Treated with IV antibiotics.\nAfebrile from day 3.',
    investigations: 'Chest X-ray: right lower lobe consolidation',
    disposition: 'ROUTINE',
    conditionAtDischarge: 'IMPROVED',
    medications: [{ medicineName: 'Amoxicillin-clavulanate 625 mg', dose: '1 tablet', frequency: 'BD', durationDays: 5, route: 'ORAL', timing: 'AFTER_FOOD' }],
    advice: 'Plenty of fluids',
    followUpDate: '2030-05-22',
  };

  beforeAll(async () => {
    ctx = await bootstrap();
    const superToken = (await tokensFor(ctx, SUPER.email, SUPER.password)).accessToken;
    for (const code of ['omicron-hospital', 'pi-hospital']) {
      await call('post', '/api/v1/tenants', superToken, { name: code, code, admin: { email: `admin@${code}.test`, fullName: 'Admin', password: STRONG_PW } }).expect(201);
    }
    admin = (await tokensFor(ctx, 'admin@omicron-hospital.test', STRONG_PW, 'omicron-hospital')).accessToken;
    otherAdmin = (await tokensFor(ctx, 'admin@pi-hospital.test', STRONG_PW, 'pi-hospital')).accessToken;
    f1 = (await call('post', '/api/v1/facilities', admin, { name: 'Main', code: 'MAIN' })).body.id;
    f2 = (await call('post', '/api/v1/facilities', admin, { name: 'Branch', code: 'BR' })).body.id;
    dept = (await call('post', '/api/v1/departments', admin, { facilityId: f1, name: 'General Medicine' }).expect(201)).body.id;
    for (const [k, r] of [['doc', 'DOCTOR'], ['doc2', 'DOCTOR'], ['nurse', 'NURSE'], ['rec', 'RECEPTIONIST'], ['lab', 'LAB_STAFF']] as const) await staff(k, r);
    await staff('branchDoc', 'DOCTOR', () => [f2]);
    await staff('otherDoc', 'DOCTOR', () => [], 'pi-hospital', () => otherAdmin);
  });

  afterAll(async () => {
    await ctx.app.close();
  });

  it('admits once per patient, with a doctor of the facility and a sensible time', async () => {
    const p = await patient();
    await admit(p, { attendingDoctorId: id.nurse }).expect(400); // not a doctor
    await admit(p, { attendingDoctorId: id.branchDoc }).expect(400); // doctor of another facility
    await admit(p, { departmentId: '00000000-0000-4000-8000-000000000000' }).expect(400);
    await admit(p, { admittedAt: new Date(NOW + 3600_000).toISOString() }).expect(400); // future
    await admit(p, { admittedAt: new Date(NOW - 8 * 86_400_000).toISOString() }).expect(400); // too late an entry
    await admit(p, {}, tok.lab).expect(403);
    await call('post', '/api/v1/admissions', tok.otherDoc, { patientId: p, facilityId: f1, attendingDoctorId: id.doc, reason: 'x x x' }).expect(404);

    const a = await admit(p, { departmentId: dept, ward: 'Male Medical', bed: '12', admittedAt: new Date(NOW - 2 * 86_400_000).toISOString() }).expect(201);
    expect(a.body).toMatchObject({ status: 'ADMITTED', ward: 'Male Medical', bed: '12', department: { name: 'General Medicine' }, currentSummary: null });
    expect(a.body.attendingDoctor.id).toBe(id.doc);
    const again = await admit(p).expect(409);
    expect(again.body.message).toBe('This patient is already admitted');
  });

  it('shows the census without clinical content to non-clinical staff', async () => {
    const p = await patient('Census Patient');
    const a = (await admit(p).expect(201)).body;
    const census = await call('get', `/api/v1/admissions?facilityId=${f1}&status=ADMITTED`, tok.rec).expect(200);
    const row = census.body.items.find((x: { id: string }) => x.id === a.id);
    expect(row).toMatchObject({ patient: { fullName: 'Census Patient' }, attendingDoctor: { id: id.doc, fullName: 'Staff doc' } });
    const asRec = await call('get', `/api/v1/admissions/${a.id}`, tok.rec).expect(200);
    expect('summary' in asRec.body).toBe(false);
    const asDoc = await call('get', `/api/v1/admissions/${a.id}`, tok.doc).expect(200);
    expect(asDoc.body.summary).toBeNull();
    await call('get', `/api/v1/admissions/${a.id}`, tok.lab).expect(403);
    await call('get', `/api/v1/admissions/${a.id}`, tok.branchDoc).expect(404); // other facility
    await call('get', `/api/v1/admissions/${a.id}`, otherAdmin).expect(404);
  });

  it('drafts, checks and discharges; the stay and the summary end together', async () => {
    const p = await patient('Discharge Patient');
    const a = (await admit(p, { departmentId: dept, ward: 'Ward 3', bed: '7' }).expect(201)).body;

    await call('post', `/api/v1/admissions/${a.id}/discharge`, tok.doc, {}).expect(409); // no draft yet
    await call('put', `/api/v1/admissions/${a.id}/discharge-summary`, tok.doc2, { finalDiagnosis: 'x' }).expect(403); // not attending
    await call('put', `/api/v1/admissions/${a.id}/discharge-summary`, tok.nurse, { finalDiagnosis: 'x' }).expect(403); // no permission
    await call('put', `/api/v1/admissions/${a.id}/discharge-summary`, tok.doc, { followUpDate: '2030-05-14' }).expect(400); // past
    await call('put', `/api/v1/admissions/${a.id}/discharge-summary`, tok.doc, { medications: [{ medicineName: 'X', dose: '1', frequency: 'OD' }] }).expect(400);

    const d1 = await call('put', `/api/v1/admissions/${a.id}/discharge-summary`, tok.doc, { finalDiagnosis: 'Pneumonia', advice: 'Rest' }).expect(200);
    expect(d1.body).toMatchObject({ status: 'DRAFT', version: 1, finalDiagnosis: 'Pneumonia', advice: 'Rest' });
    // PUT replaces: advice not sent this time, so it is cleared; the same draft row is kept.
    const d2 = await call('put', `/api/v1/admissions/${a.id}/discharge-summary`, tok.doc, { finalDiagnosis: 'Pneumonia', hospitalCourse: 'IV antibiotics' }).expect(200);
    expect(d2.body.id).toBe(d1.body.id);
    expect(d2.body.advice).toBeNull();

    // The draft is the attending doctor's working copy; other clinicians do not see it.
    expect((await call('get', `/api/v1/admissions/${a.id}`, tok.doc2).expect(200)).body.summary).toBeNull();
    expect((await call('get', `/api/v1/admissions/${a.id}`, tok.doc).expect(200)).body.summary.id).toBe(d1.body.id);
    expect((await call('get', `/api/v1/admissions/${a.id}`, tok.rec).expect(200)).body.currentSummary).toMatchObject({ status: 'DRAFT' });
    await pdf(d1.body.id, tok.doc).expect(409); // drafts are not printable

    const refused = await call('post', `/api/v1/admissions/${a.id}/discharge`, tok.doc, {}).expect(400);
    expect(refused.body.message).toBe('The discharge summary needs: how the patient left (disposition), condition at discharge');
    await call('put', `/api/v1/admissions/${a.id}/discharge-summary`, tok.doc, complete).expect(200);
    await call('post', `/api/v1/admissions/${a.id}/discharge`, tok.doc2, {}).expect(403);
    const done = await call('post', `/api/v1/admissions/${a.id}/discharge`, tok.doc, {}).expect(200);
    expect(done.body).toMatchObject({ status: 'DISCHARGED', summary: { status: 'FINAL', version: 1, disposition: 'ROUTINE' } });
    expect(done.body.dischargedAt).toBeTruthy();
    expect(done.body.summary.medications[0]).toMatchObject({ medicineName: 'Amoxicillin-clavulanate 625 mg', route: 'ORAL', durationDays: 5 });

    await call('put', `/api/v1/admissions/${a.id}/discharge-summary`, tok.doc, complete).expect(409); // ended
    await call('post', `/api/v1/admissions/${a.id}/discharge`, tok.doc, {}).expect(409);
    await call('patch', `/api/v1/admissions/${a.id}`, tok.rec, { ward: 'X' }).expect(409);
    expect((await call('get', `/api/v1/admissions/${a.id}`, tok.doc2).expect(200)).body.summary.status).toBe('FINAL'); // visible once final

    // Discharged patients can be admitted again.
    await admit(p).expect(201);
  });

  it('prints the final summary, and an amendment replaces it with a new version', async () => {
    const p = await patient('Amend Patient');
    const a = (await admit(p, { departmentId: dept, ward: 'Ward 5', bed: '2' }).expect(201)).body;
    await call('put', `/api/v1/admissions/${a.id}/discharge-summary`, tok.doc, complete).expect(200);
    const v1 = (await call('post', `/api/v1/admissions/${a.id}/discharge`, tok.doc, {}).expect(200)).body.summary;

    const r = await pdf(v1.id, tok.nurse).expect(200);
    expect(r.headers['content-type']).toBe('application/pdf');
    expect(r.headers['content-disposition']).toMatch(/discharge-UH\d+-v1\.pdf/);
    const text = (r.body as Buffer).toString('latin1');
    expect(text.startsWith('%PDF-')).toBe(true);
    for (const t of ['(DISCHARGE SUMMARY)', '(Amend Patient)', '(Community-acquired pneumonia, right lower lobe)', '(Afebrile from day 3.)', '(Amoxicillin-clavulanate 625 mg)', '(Registration details not recorded)']) {
      expect(text).toContain(t);
    }
    expect(text).not.toContain('NOT VALID');
    await pdf(v1.id, tok.rec).expect(403);
    await pdf(v1.id, tok.branchDoc).expect(404);

    await call('post', `/api/v1/discharge-summaries/${v1.id}/amend`, tok.doc2, { advice: 'More rest', reason: 'Correct advice' }).expect(403);
    await call('post', `/api/v1/discharge-summaries/${v1.id}/amend`, tok.doc, { reason: 'Nothing really' }).expect(400);
    await call('post', `/api/v1/discharge-summaries/${v1.id}/amend`, tok.doc, { advice: 'x', reason: 'no' }).expect(400);
    await call('post', `/api/v1/discharge-summaries/${v1.id}/amend`, tok.doc, { finalDiagnosis: '', reason: 'Remove diagnosis' }).expect(400); // must stay complete
    const v2 = await call('post', `/api/v1/discharge-summaries/${v1.id}/amend`, tok.doc, { advice: 'Steam inhalation twice a day', reason: 'Advice was incomplete' }).expect(201);
    expect(v2.body).toMatchObject({ status: 'FINAL', version: 2, supersedesId: v1.id, advice: 'Steam inhalation twice a day', finalDiagnosis: complete.finalDiagnosis, amendmentReason: 'Advice was incomplete' });
    await call('post', `/api/v1/discharge-summaries/${v1.id}/amend`, tok.doc, { advice: 'Again', reason: 'Second change' }).expect(409);

    const old = (await pdf(v1.id, tok.doc).expect(200)).body.toString('latin1');
    expect(old).toContain('REPLACED - NOT VALID');
    const fresh = (await pdf(v2.body.id, tok.doc).expect(200)).body.toString('latin1');
    expect(fresh).toContain('(Amended \\(version 2\\))');
    expect(fresh).not.toContain('NOT VALID');

    const got = await call('get', `/api/v1/admissions/${a.id}?includeHistory=true`, tok.doc).expect(200);
    expect(got.body.summary.id).toBe(v2.body.id);
    expect(got.body.summaryHistory.map((s: { id: string }) => s.id)).toEqual([v1.id]);
  });

  it('a deceased patient needs no condition at discharge', async () => {
    const a = (await admit(await patient()).expect(201)).body;
    await call('put', `/api/v1/admissions/${a.id}/discharge-summary`, tok.doc, { finalDiagnosis: 'Septic shock', hospitalCourse: 'Did not respond to treatment', disposition: 'DECEASED' }).expect(200);
    await call('post', `/api/v1/admissions/${a.id}/discharge`, tok.doc, {}).expect(200);
  });

  it('transfers care, and cancels an admission recorded in error', async () => {
    const p = await patient();
    const a = (await admit(p).expect(201)).body;
    await call('patch', `/api/v1/admissions/${a.id}`, tok.nurse, {}).expect(400);
    await call('patch', `/api/v1/admissions/${a.id}`, tok.nurse, { attendingDoctorId: id.branchDoc }).expect(400);
    const moved = await call('patch', `/api/v1/admissions/${a.id}`, tok.nurse, { attendingDoctorId: id.doc2, ward: 'ICU', bed: '1' }).expect(200);
    expect(moved.body).toMatchObject({ ward: 'ICU', bed: '1', attendingDoctor: { id: id.doc2 }, version: 2 });
    await call('put', `/api/v1/admissions/${a.id}/discharge-summary`, tok.doc, { advice: 'x' }).expect(403); // no longer attending
    await call('put', `/api/v1/admissions/${a.id}/discharge-summary`, tok.doc2, { advice: 'Draft by the new doctor' }).expect(200);
    await call('delete', `/api/v1/admissions/${a.id}/discharge-summary`, tok.doc2).expect(204);
    await call('delete', `/api/v1/admissions/${a.id}/discharge-summary`, tok.doc2).expect(404);

    await call('post', `/api/v1/admissions/${a.id}/cancel`, tok.rec, { reason: 'no' }).expect(400);
    const c = await call('post', `/api/v1/admissions/${a.id}/cancel`, tok.rec, { reason: 'Admitted the wrong patient' }).expect(200);
    expect(c.body).toMatchObject({ status: 'CANCELLED', cancelReason: 'Admitted the wrong patient' });
    await call('post', `/api/v1/admissions/${a.id}/cancel`, tok.rec, { reason: 'Admitted the wrong patient' }).expect(409);
    await admit(p).expect(201); // a cancelled admission does not block a new one

    const audit = await ctx.prisma.auditLog.findMany({ where: { resourceId: a.id }, select: { action: true } });
    expect(audit.map((x) => x.action)).toEqual(expect.arrayContaining(['admission.create', 'admission.update', 'admission.cancel', 'discharge.discard']));
  });
});
