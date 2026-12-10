import { rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { STRONG_PW, SUPER, TestCtx, bearer, bootstrap, tokensFor } from './helpers';

// Clock frozen at Wed 2030-05-15 07:30 IST.
const BASE_SLOT = Date.parse('2030-05-15T03:30:00.000Z');
const slotIso = (i: number) => new Date(BASE_SLOT + i * 15 * 60_000).toISOString();

const PDF = Buffer.from('%PDF-1.4\n1 0 obj << >> endobj\nCBC report for the patient\n%%EOF\n');
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);

describe('M2 step 4: diagnostic reports and attachments (e2e)', () => {
  let ctx: TestCtx;
  let admin: string;
  let otherAdmin: string;
  let f1: string;
  const tok: Record<string, string> = {};
  const id: Record<string, string> = {};
  let slot = 0;
  let phone = 9500000000;

  const call = (method: 'get' | 'post' | 'put', path: string, token: string, body?: object) => {
    const r = ctx.http()[method](path).set(bearer(token));
    return body === undefined ? r : r.send(body);
  };
  const upload = (path: string, token: string, data: Buffer, name: string, fields: Record<string, string> = {}) => {
    let r = ctx.http().post(path).set(bearer(token));
    for (const [k, v] of Object.entries(fields)) r = r.field(k, v);
    return r.attach('file', data, name);
  };
  const download = (attachmentId: string, token: string) =>
    ctx.http().get(`/api/v1/attachments/${attachmentId}`).set(bearer(token)).buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });

  async function staff(key: string, role: string, code = 'nu-hospital', adminToken = () => admin) {
    const email = `${key}@${code}.test`;
    const r = await call('post', '/api/v1/users', adminToken(), { email, fullName: `Staff ${key}`, password: STRONG_PW, role, facilityIds: key.startsWith('other') ? [] : [f1] });
    expect(r.status).toBe(201);
    id[key] = r.body.id;
    tok[key] = (await tokensFor(ctx, email, STRONG_PW, code)).accessToken;
  }

  async function openEncounter() {
    const p = await call('post', '/api/v1/patients', tok.rec, { fullName: `Dx Patient ${phone}`, dateOfBirth: '1980-01-01', gender: 'MALE', phone: `+91${phone++}`, facilityId: f1 });
    expect(p.status).toBe(201);
    const a = await call('post', '/api/v1/appointments', tok.rec, { patientId: p.body.id, doctorId: id.doc, facilityId: f1, startsAt: slotIso(slot++) });
    expect(a.status).toBe(201);
    await call('post', `/api/v1/appointments/${a.body.id}/check-in`, tok.rec, {}).expect(200);
    return (await call('post', '/api/v1/encounters', tok.doc, { appointmentId: a.body.id }).expect(201)).body.id as string;
  }

  async function orderInProcess(enc: string, test: object) {
    const o = (await call('post', '/api/v1/lab-orders', tok.doc, { encounterId: enc, tests: [test] }).expect(201)).body.items[0];
    await call('post', `/api/v1/lab-orders/${o.id}/collect-sample`, tok.lab).expect(200);
    await call('post', `/api/v1/lab-orders/${o.id}/start-processing`, tok.lab).expect(200);
    return o.id as string;
  }

  beforeAll(async () => {
    ctx = await bootstrap();
    const superToken = (await tokensFor(ctx, SUPER.email, SUPER.password)).accessToken;
    for (const code of ['nu-hospital', 'xi-hospital']) {
      await call('post', '/api/v1/tenants', superToken, { name: code, code, admin: { email: `admin@${code}.test`, fullName: 'Admin', password: STRONG_PW } }).expect(201);
    }
    admin = (await tokensFor(ctx, 'admin@nu-hospital.test', STRONG_PW, 'nu-hospital')).accessToken;
    otherAdmin = (await tokensFor(ctx, 'admin@xi-hospital.test', STRONG_PW, 'xi-hospital')).accessToken;
    f1 = (await call('post', '/api/v1/facilities', admin, { name: 'Main', code: 'MAIN' })).body.id;
    for (const [k, r] of [['doc', 'DOCTOR'], ['nurse', 'NURSE'], ['rec', 'RECEPTIONIST'], ['lab', 'LAB_STAFF'], ['lab2', 'LAB_STAFF'], ['pharm', 'PHARMACIST']]) await staff(k, r);
    await staff('otherLab', 'LAB_STAFF', 'xi-hospital', () => otherAdmin);
    await call('put', `/api/v1/doctors/${id.doc}/schedules`, admin, { facilityId: f1, entries: [{ dayOfWeek: 3, start: '09:00', end: '17:00', slotMinutes: 15 }] }).expect(200);
  });

  afterAll(async () => {
    await ctx.app.close();
    rmSync(resolve('.test-storage'), { recursive: true, force: true });
  });

  describe('results', () => {
    let enc: string;
    beforeAll(async () => {
      enc = await openEncounter();
    });

    it('still accepts a single value, as before', async () => {
      const o = await orderInProcess(enc, { testName: 'Blood sugar (fasting)' });
      const r = await call('post', `/api/v1/lab-orders/${o}/result`, tok.lab, { value: '92', unit: 'mg/dL', referenceRange: '70-100', flag: 'NORMAL' }).expect(201);
      expect(r.body.results[0]).toMatchObject({ value: '92', unit: 'mg/dL', components: [], conclusion: null });
      expect(r.body.category).toBe('LABORATORY');
    });

    it('stores measured parameters with LOINC codes, keeps a summary value, and lets a critical parameter flag the result', async () => {
      const o = await orderInProcess(enc, { testName: 'Complete blood count', testCode: '58410-2' });
      const body = {
        components: [
          { name: 'Haemoglobin', code: '718-7', value: '6.1', unit: 'g/dL', referenceRange: '13-17', flag: 'CRITICAL' },
          { name: 'WBC', code: '6690-2', value: '7.2', unit: '10^3/uL', referenceRange: '4-11', flag: 'NORMAL' },
          { name: 'Platelets', code: '777-3', value: '420', unit: '10^3/uL', referenceRange: '150-400', flag: 'HIGH' },
        ],
        conclusion: 'Severe anaemia. Repeat and correlate clinically.',
      };
      await call('post', `/api/v1/lab-orders/${o}/result`, tok.lab, { components: [{ ...body.components[0], code: 'HB' }] }).expect(400);
      await call('post', `/api/v1/lab-orders/${o}/result`, tok.lab, {}).expect(400);
      const r = await call('post', `/api/v1/lab-orders/${o}/result`, tok.lab, body).expect(201);
      const res = r.body.results[0];
      expect(res.flag).toBe('CRITICAL');
      expect(res.value).toBe('Haemoglobin 6.1 g/dL (CRITICAL); WBC 7.2 10^3/uL; Platelets 420 10^3/uL (HIGH)');
      expect(res.components.map((c: { name: string; code: string }) => [c.name, c.code])).toEqual([['Haemoglobin', '718-7'], ['WBC', '6690-2'], ['Platelets', '777-3']]);
      expect(res.conclusion).toBe(body.conclusion);

      // Clinicians see nothing until it is approved by someone else.
      let e = (await call('get', `/api/v1/encounters/${enc}`, tok.doc).expect(200)).body;
      expect(e.labOrders.find((x: { id: string }) => x.id === o).results).toEqual([]);
      await call('post', `/api/v1/lab-orders/${o}/approve`, tok.lab2).expect(200);
      e = (await call('get', `/api/v1/encounters/${enc}`, tok.doc).expect(200)).body;
      expect(e.labOrders.find((x: { id: string }) => x.id === o).results[0].components).toHaveLength(3);

      // An amendment replaces the whole set.
      const a = await call('post', `/api/v1/lab-orders/${o}/amend-result`, tok.lab, { components: [{ name: 'Haemoglobin', code: '718-7', value: '11.6', unit: 'g/dL', flag: 'LOW' }], reason: 'Sample was haemolysed; repeated' }).expect(200);
      expect(a.body.results[0]).toMatchObject({ value: 'Haemoglobin 11.6 g/dL (LOW)', flag: null, amendmentReason: 'Sample was haemolysed; repeated' });
      expect(a.body.results[0].components).toHaveLength(1);
    });

    it('records imaging orders with a written report', async () => {
      const o = await orderInProcess(enc, { testName: 'X-ray chest PA view', category: 'IMAGING' });
      await call('post', '/api/v1/lab-orders', tok.doc, { encounterId: enc, tests: [{ testName: 'MRI', category: 'SPECTROSCOPY' }] }).expect(400);
      const r = await call('post', `/api/v1/lab-orders/${o}/result`, tok.lab, { conclusion: 'No active lung lesion. Cardiac size normal.' }).expect(201);
      expect(r.body.category).toBe('IMAGING');
      expect(r.body.results[0]).toMatchObject({ value: 'No active lung lesion. Cardiac size normal.', conclusion: 'No active lung lesion. Cardiac size normal.' });
    });
  });

  describe('lab report files', () => {
    let enc: string;
    let order: string;
    let file: string;

    beforeAll(async () => {
      enc = await openEncounter();
      order = (await call('post', '/api/v1/lab-orders', tok.doc, { encounterId: enc, tests: [{ testName: 'Ultrasound abdomen', category: 'IMAGING' }] }).expect(201)).body.items[0].id;
    });

    it('can be added by lab staff once processing has started, as PDF, PNG or JPEG only', async () => {
      expect((await upload(`/api/v1/lab-orders/${order}/attachments`, tok.lab, PDF, 'usg.pdf')).status).toBe(409);
      await call('post', `/api/v1/lab-orders/${order}/collect-sample`, tok.lab).expect(200);
      await call('post', `/api/v1/lab-orders/${order}/start-processing`, tok.lab).expect(200);

      const r = await upload(`/api/v1/lab-orders/${order}/attachments`, tok.lab, PDF, '../USG "abdomen".pdf', { title: 'USG report' }).expect(201);
      file = r.body.id;
      expect(r.body).toMatchObject({ kind: 'REPORT', title: 'USG report', fileName: 'USG _abdomen_.pdf', contentType: 'application/pdf', sizeBytes: PDF.length });
      expect(r.body).not.toHaveProperty('storageKey');
      const img = await upload(`/api/v1/lab-orders/${order}/attachments`, tok.lab, PNG, 'scan.jpg').expect(201);
      expect(img.body).toMatchObject({ kind: 'IMAGE', contentType: 'image/png', fileName: 'scan.png' });

      // The declared name and type are not trusted.
      expect((await upload(`/api/v1/lab-orders/${order}/attachments`, tok.lab, Buffer.from('<html><script>alert(1)</script></html>'), 'report.pdf')).status).toBe(415);
      expect((await upload(`/api/v1/lab-orders/${order}/attachments`, tok.lab, Buffer.concat([PDF, Buffer.alloc(10 * 1024 * 1024)]), 'big.pdf')).status).toBe(413);
      expect((await ctx.http().post(`/api/v1/lab-orders/${order}/attachments`).set(bearer(tok.lab)).field('title', 'nothing')).status).toBe(400);
      expect((await upload(`/api/v1/lab-orders/${order}/attachments`, tok.doc, PDF, 'x.pdf')).status).toBe(403);
      expect((await upload(`/api/v1/lab-orders/${order}/attachments`, tok.otherLab, PDF, 'x.pdf')).status).toBe(404);
    });

    it('are stored encrypted and come back byte for byte, to lab staff before approval but not to clinicians', async () => {
      const row = await ctx.prisma.attachment.findUniqueOrThrow({ where: { id: file } });
      expect(row.sha256).toHaveLength(64);
      const got = await download(file, tok.lab2).expect(200);
      expect(got.body).toEqual(PDF);
      expect(got.headers['content-type']).toBe('application/pdf');
      expect(got.headers['x-content-type-options']).toBe('nosniff');
      expect(got.headers['content-security-policy']).toMatch(/^sandbox/);
      expect((await download(file, tok.doc)).status).toBe(404);
      expect((await download(file, tok.nurse)).status).toBe(404);
      const e = (await call('get', `/api/v1/encounters/${enc}`, tok.doc).expect(200)).body;
      expect(e.labOrders[0].attachments).toEqual([]);
      const viaLab = (await call('get', `/api/v1/lab-orders/${order}`, tok.doc).expect(200)).body;
      expect(viaLab.attachments).toEqual([]);
    });

    it('become visible to clinicians once the result is approved, and are frozen until it is amended', async () => {
      await call('post', `/api/v1/lab-orders/${order}/result`, tok.lab, { conclusion: 'Fatty liver, grade I.' }).expect(201);
      await call('post', `/api/v1/lab-orders/${order}/approve`, tok.lab2).expect(200);
      expect((await download(file, tok.doc).expect(200)).body).toEqual(PDF);
      expect((await download(file, tok.nurse)).status).toBe(200);
      expect((await download(file, tok.pharm)).status).toBe(404);
      expect((await download(file, tok.rec)).status).toBe(404);
      expect((await download(file, tok.otherLab)).status).toBe(404);
      const e = (await call('get', `/api/v1/encounters/${enc}`, tok.doc).expect(200)).body;
      expect(e.labOrders[0].attachments.map((a: { title: string }) => a.title)).toEqual(['USG report', 'scan.png']);

      expect((await upload(`/api/v1/lab-orders/${order}/attachments`, tok.lab, PDF, 'late.pdf')).status).toBe(409);
      await call('post', `/api/v1/attachments/${file}/remove`, tok.lab, { reason: 'Wrong patient file' }).expect(409);

      await call('post', `/api/v1/lab-orders/${order}/amend-result`, tok.lab, { conclusion: 'Fatty liver, grade I. No gallstones.', reason: 'Report text completed' }).expect(200);
      await call('post', `/api/v1/attachments/${file}/remove`, tok.lab2, { reason: 'Wrong patient file' }).expect(403);
      await call('post', `/api/v1/attachments/${file}/remove`, tok.lab, { reason: 'no' }).expect(400);
      const removed = await call('post', `/api/v1/attachments/${file}/remove`, tok.lab, { reason: 'Wrong patient file' }).expect(200);
      expect(removed.body.removedReason).toBe('Wrong patient file');
      await call('post', `/api/v1/attachments/${file}/remove`, tok.lab, { reason: 'Wrong patient file' }).expect(409);
      expect((await download(file, tok.lab)).status).toBe(410);
      const o = (await call('get', `/api/v1/lab-orders/${order}`, tok.lab).expect(200)).body;
      expect(o.attachments.map((a: { title: string }) => a.title)).toEqual(['scan.png']);

      const actions = (await ctx.prisma.auditLog.findMany({ where: { resourceId: file }, orderBy: { createdAt: 'asc' } })).map((a) => a.action);
      expect(actions[0]).toBe('attachment.upload');
      expect(actions).toContain('attachment.download');
      expect(actions.at(-1)).toBe('attachment.remove');
    });
  });

  describe('encounter documents', () => {
    it('can be added by doctors and nurses during the visit and read by clinical staff', async () => {
      const enc = await openEncounter();
      const r = await upload(`/api/v1/encounters/${enc}/attachments`, tok.nurse, PDF, 'old-discharge.pdf', { title: 'Discharge summary 2029, City Hospital' }).expect(201);
      expect(r.body.kind).toBe('DOCUMENT');
      expect((await upload(`/api/v1/encounters/${enc}/attachments`, tok.rec, PDF, 'x.pdf')).status).toBe(403);
      expect((await upload(`/api/v1/encounters/${enc}/attachments`, tok.lab, PDF, 'x.pdf')).status).toBe(403);

      const e = (await call('get', `/api/v1/encounters/${enc}`, tok.doc).expect(200)).body;
      expect(e.attachments.map((a: { title: string }) => a.title)).toEqual(['Discharge summary 2029, City Hospital']);
      expect((await download(r.body.id, tok.doc).expect(200)).body).toEqual(PDF);
      expect((await download(r.body.id, tok.lab)).status).toBe(404);

      await call('post', `/api/v1/encounters/${enc}/diagnoses`, tok.doc, { description: 'Follow-up visit', type: 'PRIMARY' }).expect(201);
      await call('post', `/api/v1/encounters/${enc}/complete`, tok.doc, {}).expect(200);
      expect((await upload(`/api/v1/encounters/${enc}/attachments`, tok.nurse, PDF, 'late.pdf')).status).toBe(409);
      await call('post', `/api/v1/attachments/${r.body.id}/remove`, tok.nurse, { reason: 'Uploaded twice' }).expect(409);
    });
  });
});
