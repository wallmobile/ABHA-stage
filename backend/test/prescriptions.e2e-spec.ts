import { STRONG_PW, SUPER, TestCtx, bearer, bootstrap, tokensFor } from './helpers';

// Clock frozen at Wed 2030-05-15 07:30 IST.
const BASE_SLOT = Date.parse('2030-05-15T03:30:00.000Z');
const slotIso = (i: number) => new Date(BASE_SLOT + i * 15 * 60_000).toISOString();
const ANY = '00000000-0000-4000-8000-000000000000';

describe('M2 step 3: prescriptions (e2e)', () => {
  let ctx: TestCtx;
  let admin: string;
  let otherAdmin: string;
  let f1: string;
  const tok: Record<string, string> = {};
  const id: Record<string, string> = {};
  let slot = 0;
  let phone = 9400000000;

  const call = (method: 'get' | 'post' | 'put' | 'delete', path: string, token: string, body?: object) => {
    const r = ctx.http()[method](path).set(bearer(token));
    return body === undefined ? r : r.send(body);
  };
  const pdf = (rx: string, token: string) =>
    ctx.http().get(`/api/v1/prescriptions/${rx}/pdf`).set(bearer(token)).buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });

  async function staff(key: string, role: string, code = 'lambda-hospital', adminToken = () => admin) {
    const email = `${key}@${code}.test`;
    const r = await call('post', '/api/v1/users', adminToken(), { email, fullName: `Staff ${key}`, password: STRONG_PW, role, facilityIds: key.startsWith('other') ? [] : [f1] });
    expect(r.status).toBe(201);
    id[key] = r.body.id;
    tok[key] = (await tokensFor(ctx, email, STRONG_PW, code)).accessToken;
  }

  async function openEncounter() {
    const p = await call('post', '/api/v1/patients', tok.rec, { fullName: `Rx Patient ${phone}`, dateOfBirth: '1990-05-16', gender: 'FEMALE', phone: `+91${phone++}`, facilityId: f1 });
    expect(p.status).toBe(201);
    const a = await call('post', '/api/v1/appointments', tok.rec, { patientId: p.body.id, doctorId: id.doc, facilityId: f1, startsAt: slotIso(slot++) });
    expect(a.status).toBe(201);
    await call('post', `/api/v1/appointments/${a.body.id}/check-in`, tok.rec, {}).expect(200);
    const enc = (await call('post', '/api/v1/encounters', tok.doc, { appointmentId: a.body.id }).expect(201)).body.id as string;
    return { enc, patient: p.body.id as string, name: p.body.fullName as string };
  }

  const item = (medicineName: string, extra: object = {}) => ({ medicineName, dose: '1 tablet', frequency: 'BD', durationDays: 5, quantity: 10, ...extra });

  beforeAll(async () => {
    ctx = await bootstrap();
    const superToken = (await tokensFor(ctx, SUPER.email, SUPER.password)).accessToken;
    for (const code of ['lambda-hospital', 'mu-hospital']) {
      await call('post', '/api/v1/tenants', superToken, { name: code, code, admin: { email: `admin@${code}.test`, fullName: 'Admin', password: STRONG_PW } }).expect(201);
    }
    admin = (await tokensFor(ctx, 'admin@lambda-hospital.test', STRONG_PW, 'lambda-hospital')).accessToken;
    otherAdmin = (await tokensFor(ctx, 'admin@mu-hospital.test', STRONG_PW, 'mu-hospital')).accessToken;
    f1 = (await call('post', '/api/v1/facilities', admin, { name: 'Main', code: 'MAIN' })).body.id;
    for (const [k, r] of [['doc', 'DOCTOR'], ['doc2', 'DOCTOR'], ['nurse', 'NURSE'], ['rec', 'RECEPTIONIST'], ['pharm', 'PHARMACIST'], ['lab', 'LAB_STAFF']]) await staff(k, r);
    await staff('otherDoc', 'DOCTOR', 'mu-hospital', () => otherAdmin);
    await call('put', `/api/v1/doctors/${id.doc}/schedules`, admin, { facilityId: f1, entries: [{ dayOfWeek: 3, start: '09:00', end: '17:00', slotMinutes: 15 }] }).expect(200);
  });

  afterAll(async () => {
    await ctx.app.close();
  });

  it('still issues directly when no draft is asked for, keeping route, timing, advice and order', async () => {
    const { enc } = await openEncounter();
    const r = await call('post', `/api/v1/encounters/${enc}/prescriptions`, tok.doc, {
      items: [item('Zinc', { route: 'ORAL', timing: 'AFTER_FOOD' }), item('Amoxicillin'), item('Betadine gargle', { route: 'TOPICAL' })],
      advice: 'Warm fluids',
    }).expect(201);
    expect(r.body).toMatchObject({ status: 'ACTIVE', version: 1, advice: 'Warm fluids' });
    expect(r.body.issuedAt).toBeTruthy();
    expect(r.body.items.map((i: { medicineName: string }) => i.medicineName)).toEqual(['Zinc', 'Amoxicillin', 'Betadine gargle']);
    expect(r.body.items[0]).toMatchObject({ route: 'ORAL', timing: 'AFTER_FOOD', position: 0 });
    await call('post', `/api/v1/encounters/${enc}/prescriptions`, tok.doc, { items: [item('X', { route: 'BY_MAGIC' })] }).expect(400);
    const queue = await call('get', `/api/v1/prescriptions?facilityId=${f1}`, tok.pharm).expect(200);
    expect(queue.body.items.some((x: { id: string }) => x.id === r.body.id)).toBe(true);
  });

  describe('drafts', () => {
    let enc: string;
    let draft: string;

    beforeAll(async () => {
      ({ enc } = await openEncounter());
      const r = await call('post', `/api/v1/encounters/${enc}/prescriptions`, tok.doc, { items: [item('Cetirizine')], draft: true }).expect(201);
      expect(r.body).toMatchObject({ status: 'DRAFT', issuedAt: null });
      draft = r.body.id;
    });

    it('are hidden from the pharmacy and cannot be dispensed or printed', async () => {
      const queue = await call('get', `/api/v1/prescriptions?facilityId=${f1}`, tok.pharm).expect(200);
      expect(queue.body.items.some((x: { id: string }) => x.id === draft)).toBe(false);
      await call('get', `/api/v1/prescriptions/${draft}`, tok.pharm).expect(404);
      const d = await call('post', `/api/v1/prescriptions/${draft}/dispense`, tok.pharm, { lines: [{ prescriptionItemId: ANY, inventoryItemId: ANY, quantity: 1 }] });
      expect(d.status).toBe(409);
      expect((await pdf(draft, tok.doc)).status).toBe(409);
      // Not listed for printing in the patient's history either.
      const enc2 = (await call('get', `/api/v1/encounters/${enc}`, tok.doc).expect(200)).body;
      const hist = await call('get', `/api/v1/patients/${enc2.patient.id}/encounters`, tok.doc).expect(200);
      expect(hist.body.items[0].prescriptions).toEqual([]);
    });

    it('can be edited only by the prescribing doctor, and block completing the encounter', async () => {
      const r = await call('put', `/api/v1/prescriptions/${draft}/draft`, tok.doc, { items: [item('Levocetirizine', { timing: 'BEDTIME' }), item('Saline nasal spray', { route: 'NASAL' })], advice: 'Avoid dust' }).expect(200);
      expect(r.body.items.map((i: { medicineName: string }) => i.medicineName)).toEqual(['Levocetirizine', 'Saline nasal spray']);
      expect(r.body.advice).toBe('Avoid dust');
      await call('put', `/api/v1/prescriptions/${draft}/draft`, tok.doc2, { items: [item('Other medicine')] }).expect(403);
      await call('put', `/api/v1/prescriptions/${draft}/draft`, tok.otherDoc, { items: [item('Other medicine')] }).expect(404);
      await call('put', `/api/v1/prescriptions/${draft}/draft`, tok.doc, { items: [] }).expect(400);
      await call('post', `/api/v1/prescriptions/${draft}/revise`, tok.doc, { items: [item('Other medicine')], reason: 'Testing revise' }).expect(409);

      await call('post', `/api/v1/encounters/${enc}/diagnoses`, tok.doc, { description: 'Allergic rhinitis', type: 'PRIMARY' }).expect(201);
      const blocked = await call('post', `/api/v1/encounters/${enc}/complete`, tok.doc, {}).expect(409);
      expect(blocked.body.message).toMatch(/draft prescription/);
    });

    it('are issued once, then become an ordinary prescription', async () => {
      await call('post', `/api/v1/prescriptions/${draft}/issue`, tok.doc2).expect(403);
      const r = await call('post', `/api/v1/prescriptions/${draft}/issue`, tok.doc).expect(200);
      expect(r.body.status).toBe('ACTIVE');
      expect(r.body.issuedAt).toBeTruthy();
      await call('post', `/api/v1/prescriptions/${draft}/issue`, tok.doc).expect(409);
      await call('put', `/api/v1/prescriptions/${draft}/draft`, tok.doc, { items: [item('Other medicine')] }).expect(409);
      await call('delete', `/api/v1/prescriptions/${draft}/draft`, tok.doc).expect(409);
      await call('get', `/api/v1/prescriptions/${draft}`, tok.pharm).expect(200);
    });

    it('can be discarded', async () => {
      const r = await call('post', `/api/v1/encounters/${enc}/prescriptions`, tok.doc, { items: [item('Vitamin C')], draft: true }).expect(201);
      await call('delete', `/api/v1/prescriptions/${r.body.id}/draft`, tok.doc2).expect(403);
      await call('delete', `/api/v1/prescriptions/${r.body.id}/draft`, tok.doc).expect(204);
      const e = (await call('get', `/api/v1/encounters/${enc}`, tok.doc).expect(200)).body;
      expect(e.prescriptions.some((x: { id: string }) => x.id === r.body.id)).toBe(false);
      await call('post', `/api/v1/encounters/${enc}/complete`, tok.doc, {}).expect(200);
      const audit = await ctx.prisma.auditLog.findMany({ where: { resourceId: r.body.id }, orderBy: { createdAt: 'asc' } });
      expect(audit.map((a) => a.action)).toEqual(['prescription.draft.create', 'prescription.draft.discard']);
    });
  });

  describe('revisions', () => {
    let enc: string;
    let v1: string;
    let v2: string;

    beforeAll(async () => {
      ({ enc } = await openEncounter());
      v1 = (await call('post', `/api/v1/encounters/${enc}/prescriptions`, tok.doc, { items: [item('Ibuprofen 400 mg')], advice: 'Rest' }).expect(201)).body.id;
    });

    it('replace an undispensed prescription with a new version and a reason', async () => {
      await call('post', `/api/v1/prescriptions/${v1}/revise`, tok.doc, { items: [item('Paracetamol 650 mg')], reason: 'x' }).expect(400);
      await call('post', `/api/v1/prescriptions/${v1}/revise`, tok.doc2, { items: [item('Paracetamol 650 mg')], reason: 'Gastric upset' }).expect(403);
      const r = await call('post', `/api/v1/prescriptions/${v1}/revise`, tok.doc, { items: [item('Paracetamol 650 mg')], reason: 'Gastric upset with NSAID' }).expect(201);
      v2 = r.body.id;
      expect(r.body).toMatchObject({ status: 'ACTIVE', version: 2, supersedesId: v1, amendmentReason: 'Gastric upset with NSAID', advice: 'Rest' });
      const old = (await call('get', `/api/v1/prescriptions/${v1}`, tok.pharm).expect(200)).body;
      expect(old.status).toBe('CANCELLED');
      expect(old.cancelReason).toBe('Replaced by a revision: Gastric upset with NSAID');
      await call('post', `/api/v1/prescriptions/${v1}/revise`, tok.doc, { items: [item('Again')], reason: 'Second try' }).expect(409);
      const queue = await call('get', `/api/v1/prescriptions?facilityId=${f1}`, tok.pharm).expect(200);
      const ids = queue.body.items.map((x: { id: string }) => x.id);
      expect(ids).toContain(v2);
      expect(ids).not.toContain(v1);
    });

    it('are allowed after the encounter is completed, but not for a cancelled prescription', async () => {
      await call('post', `/api/v1/encounters/${enc}/diagnoses`, tok.doc, { description: 'Myalgia', type: 'PRIMARY' }).expect(201);
      await call('post', `/api/v1/encounters/${enc}/complete`, tok.doc, { followUpDate: '2030-05-20', followUpInstructions: 'Come back if pain persists' }).expect(200);
      const v3 = await call('post', `/api/v1/prescriptions/${v2}/revise`, tok.doc, { items: [item('Paracetamol 500 mg')], advice: '', reason: 'Lower dose for weight' }).expect(201);
      expect(v3.body).toMatchObject({ version: 3, advice: null });
      await call('post', `/api/v1/prescriptions/${v3.body.id}/cancel`, tok.doc, { reason: 'Not needed' }).expect(200);
      await call('post', `/api/v1/prescriptions/${v3.body.id}/revise`, tok.doc, { items: [item('Other medicine')], reason: 'After cancel' }).expect(409);
    });
  });

  describe('printable copy', () => {
    let rx: string;
    let name: string;

    beforeAll(async () => {
      const o = await openEncounter();
      name = o.name;
      await call('put', `/api/v1/users/${id.doc}/practitioner`, admin, { qualification: 'MBBS, MD', registrationNumber: 'LMC-998877', registrationCouncil: 'Lambda Medical Council' }).expect(200);
      await call('post', `/api/v1/patients/${o.patient}/allergies`, tok.nurse, { substance: 'Sulfa drugs', category: 'MEDICATION', reaction: 'Rash' }).expect(201);
      await call('post', `/api/v1/encounters/${o.enc}/diagnoses`, tok.doc, { description: 'Urinary tract infection', type: 'PRIMARY' }).expect(201);
      rx = (await call('post', `/api/v1/encounters/${o.enc}/prescriptions`, tok.doc, {
        items: [item('Nitrofurantoin 100 mg', { route: 'ORAL', timing: 'WITH_FOOD', instructions: 'Complete the course' })], advice: 'Drink 3 litres of water a day',
      }).expect(201)).body.id;
    });

    it('is a PDF with the doctor registration, patient, allergies and medicines', async () => {
      const r = await pdf(rx, tok.doc).expect(200);
      expect(r.headers['content-type']).toBe('application/pdf');
      expect(r.headers['content-disposition']).toMatch(/^inline; filename="prescription-UH\d+-v1\.pdf"$/);
      const s = (r.body as Buffer).toString('latin1');
      expect(s.startsWith('%PDF-1.4')).toBe(true);
      for (const text of [
        '(lambda-hospital)', '(Main)', '(Staff doc)', '(Reg. No. LMC-998877, Lambda Medical Council)', `(${name})`, '(39 years, Female)',
        '(Known allergies: Sulfa drugs \\(Rash\\))', '(Diagnosis: Urinary tract infection)', '(Nitrofurantoin 100 mg)', '(By mouth, With food)',
        '(Complete the course)', '(Drink 3 litres of water a day)',
      ]) expect(s).toContain(text);
      const audit = await ctx.prisma.auditLog.findFirst({ where: { action: 'prescription.print', resourceId: rx } });
      expect(audit).toBeTruthy();
    });

    it('is available to clinical staff and the pharmacy only, within the hospital', async () => {
      await pdf(rx, tok.nurse).expect(200);
      await pdf(rx, tok.pharm).expect(200);
      expect((await pdf(rx, tok.rec)).status).toBe(403);
      expect((await pdf(rx, tok.lab)).status).toBe(403);
      expect((await pdf(rx, tok.otherDoc)).status).toBe(404);
    });

    it('marks a replaced version as not valid', async () => {
      await call('post', `/api/v1/prescriptions/${rx}/revise`, tok.doc, { items: [item('Fosfomycin 3 g')], reason: 'Single dose preferred' }).expect(201);
      const s = ((await pdf(rx, tok.pharm).expect(200)).body as Buffer).toString('latin1');
      expect(s).toContain('(REPLACED - NOT VALID)');
      expect(s).toContain('(This version was replaced by a later revision and must not be dispensed.)');
    });
  });
});
