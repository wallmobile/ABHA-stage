import { STRONG_PW, SUPER, TestCtx, bearer, bootstrap, tokensFor } from './helpers';

// Clock frozen at Wed 2030-05-15 07:30 IST.
const BASE_SLOT = Date.parse('2030-05-15T03:30:00.000Z');
const slotIso = (i: number) => new Date(BASE_SLOT + i * 15 * 60_000).toISOString();

describe('M2 step 2: EMR foundation (e2e)', () => {
  let ctx: TestCtx;
  let admin: string;
  let otherAdmin: string;
  let otherDoc: string;
  let f1: string;
  const tok: Record<string, string> = {};
  const id: Record<string, string> = {};
  let slot = 0;
  let phone = 9300000000;

  const call = (method: 'get' | 'post' | 'put', path: string, token: string, body?: object) => {
    const r = ctx.http()[method](path).set(bearer(token));
    return body === undefined ? r : r.send(body);
  };

  async function staff(key: string, role: string, code = 'iota-hospital', adminToken = () => admin) {
    const email = `${key}@${code}.test`;
    const r = await call('post', '/api/v1/users', adminToken(), { email, fullName: `Staff ${key}`, password: STRONG_PW, role, facilityIds: key.startsWith('other') ? [] : [f1] });
    expect(r.status).toBe(201);
    id[key] = r.body.id;
    tok[key] = (await tokensFor(ctx, email, STRONG_PW, code)).accessToken;
  }

  async function newPatient() {
    const p = await call('post', '/api/v1/patients', tok.rec, { fullName: `Emr Patient ${phone}`, dateOfBirth: '1970-01-01', gender: 'MALE', phone: `+91${phone++}`, facilityId: f1 });
    expect(p.status).toBe(201);
    return p.body.id as string;
  }

  async function openEncounter(patientId: string) {
    const a = await call('post', '/api/v1/appointments', tok.rec, { patientId, doctorId: id.doc, facilityId: f1, startsAt: slotIso(slot++) });
    expect(a.status).toBe(201);
    await call('post', `/api/v1/appointments/${a.body.id}/check-in`, tok.rec, {}).expect(200);
    return (await call('post', '/api/v1/encounters', tok.doc, { appointmentId: a.body.id }).expect(201)).body.id as string;
  }

  beforeAll(async () => {
    ctx = await bootstrap();
    const superToken = (await tokensFor(ctx, SUPER.email, SUPER.password)).accessToken;
    for (const code of ['iota-hospital', 'kappa2-hospital']) {
      await call('post', '/api/v1/tenants', superToken, { name: code, code, admin: { email: `admin@${code}.test`, fullName: 'Admin', password: STRONG_PW } }).expect(201);
    }
    admin = (await tokensFor(ctx, 'admin@iota-hospital.test', STRONG_PW, 'iota-hospital')).accessToken;
    otherAdmin = (await tokensFor(ctx, 'admin@kappa2-hospital.test', STRONG_PW, 'kappa2-hospital')).accessToken;
    f1 = (await call('post', '/api/v1/facilities', admin, { name: 'Main', code: 'MAIN' })).body.id;
    for (const [k, r] of [['doc', 'DOCTOR'], ['doc2', 'DOCTOR'], ['nurse', 'NURSE'], ['rec', 'RECEPTIONIST'], ['lab', 'LAB_STAFF']]) await staff(k, r);
    await staff('otherDoc', 'DOCTOR', 'kappa2-hospital', () => otherAdmin);
    otherDoc = tok.otherDoc;
    await call('put', `/api/v1/doctors/${id.doc}/schedules`, admin, { facilityId: f1, entries: [{ dayOfWeek: 3, start: '09:00', end: '17:00', slotMinutes: 15 }] }).expect(200);
  });

  afterAll(async () => {
    await ctx.app.close();
  });

  describe('practitioner details', () => {
    const profile = { qualification: 'MBBS, MD (Medicine)', registrationNumber: 'kmc-12345', registrationCouncil: 'Karnataka Medical Council', specialty: 'General Medicine' };

    it('lets the hospital admin record a doctor\'s registration, validated', async () => {
      // The raw text: supertest reads an empty body as {} too.
      expect((await call('get', `/api/v1/users/${id.doc}/practitioner`, admin).expect(200)).text).toBe('{}');
      await call('put', `/api/v1/users/${id.doc}/practitioner`, admin, { ...profile, hprId: '1234' }).expect(400);
      const saved = await call('put', `/api/v1/users/${id.doc}/practitioner`, admin, { ...profile, hprId: '71123456789012' }).expect(200);
      expect(saved.body).toMatchObject({ registrationNumber: 'KMC-12345', hprId: '71123456789012' });
      expect((await call('get', `/api/v1/users/${id.doc}/practitioner`, admin).expect(200)).body.qualification).toBe('MBBS, MD (Medicine)');
    });

    it('refuses a duplicate registration, a non-doctor, other staff and other hospitals', async () => {
      await call('put', `/api/v1/users/${id.doc2}/practitioner`, admin, profile).expect(409);
      await call('put', `/api/v1/users/${id.nurse}/practitioner`, admin, profile).expect(404);
      await call('put', `/api/v1/users/${id.doc}/practitioner`, tok.doc, profile).expect(403);
      await call('get', `/api/v1/users/${id.doc}/practitioner`, otherAdmin).expect(404);
    });
  });

  describe('history and allergies', () => {
    let patient: string;
    let allergyId: string;

    beforeAll(async () => {
      patient = await newPatient();
    });

    it('lets doctors and nurses record allergies and history, and nobody else', async () => {
      const a = await call('post', `/api/v1/patients/${patient}/allergies`, tok.doc, {
        substance: 'Penicillin', code: '764146007', category: 'MEDICATION', reaction: 'Hives', severity: 'MODERATE', criticality: 'HIGH',
      }).expect(201);
      allergyId = a.body.id;
      await call('post', `/api/v1/patients/${patient}/history`, tok.nurse, { kind: 'CONDITION', description: 'Type 2 diabetes', onset: '2015' }).expect(201);
      await call('post', `/api/v1/patients/${patient}/history`, tok.doc, { kind: 'SURGERY', description: 'Appendectomy', onset: '2001', status: 'RESOLVED' }).expect(201);
      await call('post', `/api/v1/patients/${patient}/history`, tok.doc, { kind: 'FAMILY', description: 'Hypertension', relationship: 'father' }).expect(201);
      await call('post', `/api/v1/patients/${patient}/history`, tok.doc, { kind: 'MEDICATION', description: 'Metformin 500 mg twice daily' }).expect(201);

      await call('post', `/api/v1/patients/${patient}/history`, tok.doc, { kind: 'FAMILY', description: 'Asthma' }).expect(400);
      await call('post', `/api/v1/patients/${patient}/allergies`, tok.doc, { substance: 'Peanut', category: 'FOOD', code: 'abc' }).expect(400);
      await call('post', `/api/v1/patients/${patient}/allergies`, tok.rec, { substance: 'Dust', category: 'ENVIRONMENT' }).expect(403);
      await call('post', `/api/v1/patients/${patient}/allergies`, tok.lab, { substance: 'Dust', category: 'ENVIRONMENT' }).expect(403);
      await call('post', `/api/v1/patients/${patient}/allergies`, otherDoc, { substance: 'Dust', category: 'ENVIRONMENT' }).expect(404);
    });

    it('returns the record grouped by section, for clinical staff only, and audits the read', async () => {
      const r = (await call('get', `/api/v1/patients/${patient}/emr`, tok.nurse).expect(200)).body;
      expect(r.allergies.map((a: { substance: string }) => a.substance)).toEqual(['Penicillin']);
      expect(r.conditions[0]).toMatchObject({ description: 'Type 2 diabetes', status: 'ACTIVE', onset: '2015' });
      expect(r.surgeries[0].status).toBe('RESOLVED');
      expect(r.familyHistory[0].relationship).toBe('FATHER');
      expect(r.medications).toHaveLength(1);
      await call('get', `/api/v1/patients/${patient}/emr`, tok.rec).expect(403);
      await call('get', `/api/v1/patients/${patient}/emr`, otherDoc).expect(404);
      expect(await ctx.prisma.auditLog.count({ where: { action: 'emr.read', resourceId: patient } })).toBe(1);
    });

    it('corrects an entry by a new version with a reason, keeping the old one', async () => {
      await call('post', `/api/v1/allergies/${allergyId}/amend`, tok.doc, { reason: 'Nothing changed here' }).expect(400);
      await call('post', `/api/v1/allergies/${allergyId}/amend`, tok.doc, { severity: 'SEVERE' }).expect(400); // no reason
      const v2 = await call('post', `/api/v1/allergies/${allergyId}/amend`, tok.nurse, { severity: 'SEVERE', reason: 'Anaphylaxis reported by family' }).expect(200);
      expect(v2.body).toMatchObject({ substance: 'Penicillin', severity: 'SEVERE', reaction: 'Hives', supersedesId: allergyId });
      // The old version can no longer be amended.
      await call('post', `/api/v1/allergies/${allergyId}/amend`, tok.doc, { severity: 'MILD', reason: 'Late correction' }).expect(409);
      await call('post', `/api/v1/allergies/${v2.body.id}/amend`, otherDoc, { severity: 'MILD', reason: 'Not my hospital' }).expect(404);

      const current = (await call('get', `/api/v1/patients/${patient}/emr`, tok.doc).expect(200)).body.allergies;
      expect(current).toHaveLength(1);
      expect(current[0].id).toBe(v2.body.id);
      const all = (await call('get', `/api/v1/patients/${patient}/emr?includeHistory=true`, tok.doc).expect(200)).body.allergies;
      expect(all).toHaveLength(2);

      const withdrawn = await call('post', `/api/v1/allergies/${v2.body.id}/amend`, tok.doc, { status: 'ENTERED_IN_ERROR', reason: 'Recorded on the wrong patient' }).expect(200);
      expect(withdrawn.body.status).toBe('ENTERED_IN_ERROR');
    });

    it('keeps clinical content out of the audit log', async () => {
      const logs = JSON.stringify(await ctx.prisma.auditLog.findMany({ where: { action: { in: ['allergy.create', 'allergy.amend', 'history.create'] } } }));
      for (const text of ['Penicillin', 'Hives', 'diabetes', 'Anaphylaxis']) expect(logs).not.toContain(text);
    });
  });

  describe('consultation findings and BMI', () => {
    let patient: string;
    let enc: string;

    beforeAll(async () => {
      patient = await newPatient();
      enc = await openEncounter(patient);
    });

    it('records chief complaints, examination and plan, versioning each save', async () => {
      const body = {
        chiefComplaints: [{ complaint: 'Fever', duration: '3 days' }, { complaint: 'Cough' }],
        symptoms: 'Dry cough, body ache', examination: 'Throat congested; chest clear', treatmentPlan: 'Symptomatic care, review in 3 days',
      };
      const v1 = await call('put', `/api/v1/encounters/${enc}/consultation`, tok.doc, body).expect(200);
      const v2 = await call('put', `/api/v1/encounters/${enc}/consultation`, tok.doc, { ...body, observations: 'Mild dehydration' }).expect(200);
      expect(v2.body.supersedesId).toBe(v1.body.id);
      await call('put', `/api/v1/encounters/${enc}/consultation`, tok.doc, { chiefComplaints: [] }).expect(400);
      await call('put', `/api/v1/encounters/${enc}/consultation`, tok.doc2, body).expect(403);
      await call('put', `/api/v1/encounters/${enc}/consultation`, tok.nurse, body).expect(403);

      const e = (await call('get', `/api/v1/encounters/${enc}`, tok.nurse).expect(200)).body;
      expect(e.consultation).toMatchObject({ id: v2.body.id, observations: 'Mild dehydration' });
      expect(e.consultation.chiefComplaints).toEqual([{ complaint: 'Fever', duration: '3 days' }, { complaint: 'Cough' }]);
    });

    it('adds BMI to each vitals reading without changing the rest of the encounter', async () => {
      await call('post', `/api/v1/encounters/${enc}/vitals`, tok.nurse, { weightKg: 70, heightCm: 175, systolic: 120, diastolic: 80 }).expect(201);
      await call('post', `/api/v1/encounters/${enc}/vitals`, tok.nurse, { pulse: 80 }).expect(201);
      const e = (await call('get', `/api/v1/encounters/${enc}`, tok.doc).expect(200)).body;
      expect(e.vitals.map((v: { bmi: number | null }) => v.bmi)).toEqual([22.9, null]);
      for (const key of ['patient', 'notes', 'diagnoses', 'prescriptions', 'labOrders', 'status']) expect(e).toHaveProperty(key);
    });

    it('needs a reason once the consultation is completed, and keeps every version', async () => {
      await call('post', `/api/v1/encounters/${enc}/diagnoses`, tok.doc, { description: 'Acute pharyngitis', type: 'PRIMARY' }).expect(201);
      await call('post', `/api/v1/encounters/${enc}/complete`, tok.doc, {}).expect(200);
      const body = { chiefComplaints: [{ complaint: 'Fever', duration: '4 days' }], examination: 'Throat congested' };
      await call('put', `/api/v1/encounters/${enc}/consultation`, tok.doc, body).expect(400);
      const amended = await call('put', `/api/v1/encounters/${enc}/consultation`, tok.doc, { ...body, reason: 'Duration corrected by patient' }).expect(200);
      expect(amended.body.amendmentReason).toBe('Duration corrected by patient');
      const e = (await call('get', `/api/v1/encounters/${enc}?includeHistory=true`, tok.doc).expect(200)).body;
      expect(e.consultationHistory).toHaveLength(3);
      expect(e.consultationHistory.filter((c: { supersededAt: string | null }) => !c.supersededAt)).toHaveLength(1);
      expect(await ctx.prisma.auditLog.count({ where: { action: 'consultation.amend', resourceId: enc } })).toBe(1);
    });
  });
});
