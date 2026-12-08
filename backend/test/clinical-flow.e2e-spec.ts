import { STRONG_PW, SUPER, TestCtx, bearer, bootstrap, tokensFor } from './helpers';

// Clock is frozen at Wed 2030-05-15 07:30 IST. Doctors work 09:00-17:00 Wed in 15-minute slots.
const BASE_SLOT = Date.parse('2030-05-15T03:30:00.000Z');
const slotIso = (i: number) => new Date(BASE_SLOT + i * 15 * 60_000).toISOString();

describe('Phase 4a: encounters, clinical records, laboratory (e2e)', () => {
  let ctx: TestCtx;
  let admin: string;
  let f1: string;
  let f2: string;
  const tok: Record<string, string> = {};
  const id: Record<string, string> = {};
  let slotCounter = 0;
  let phone = 9100000000;

  const call = (method: 'get' | 'post' | 'patch' | 'put', path: string, token: string, body?: object) => {
    const r = ctx.http()[method](path).set(bearer(token));
    return body === undefined ? r : r.send(body);
  };

  async function staff(key: string, role: string, facilityIds: string[]) {
    const email = `${key}@eps.test`;
    const r = await call('post', '/api/v1/users', admin, { email, fullName: `Staff ${key}`, password: STRONG_PW, role, facilityIds });
    expect(r.status).toBe(201);
    id[key] = r.body.id;
    tok[key] = (await tokensFor(ctx, email, STRONG_PW, 'epsilon-hospital')).accessToken;
  }

  /** A patient who is checked in and ready for the doctor, but no encounter yet. */
  async function checkedIn(doctor: string) {
    const p = await call('post', '/api/v1/patients', tok.rec, {
      fullName: `Clinical Patient ${slotCounter}`, dateOfBirth: '1980-02-02', gender: 'MALE', phone: `+91${phone++}`, facilityId: f1,
    });
    expect(p.status).toBe(201);
    const a = await call('post', '/api/v1/appointments', tok.rec, {
      patientId: p.body.id, doctorId: id[doctor], facilityId: f1, startsAt: slotIso(slotCounter++),
    });
    expect(a.status).toBe(201);
    await call('post', `/api/v1/appointments/${a.body.id}/check-in`, tok.rec, {}).expect(200);
    return { patientId: p.body.id as string, appointmentId: a.body.id as string };
  }

  async function openEncounter(doctor: string) {
    const c = await checkedIn(doctor);
    const e = await call('post', '/api/v1/encounters', tok[doctor], { appointmentId: c.appointmentId });
    expect(e.status).toBe(201);
    return { ...c, encounterId: e.body.id as string };
  }

  beforeAll(async () => {
    ctx = await bootstrap();
    const superToken = (await tokensFor(ctx, SUPER.email, SUPER.password)).accessToken;
    for (const code of ['epsilon-hospital', 'zeta-hospital']) {
      await call('post', '/api/v1/tenants', superToken, {
        name: code, code, admin: { email: `admin@${code}.test`, fullName: 'Admin', password: STRONG_PW },
      }).expect(201);
    }
    admin = (await tokensFor(ctx, 'admin@epsilon-hospital.test', STRONG_PW, 'epsilon-hospital')).accessToken;
    f1 = (await call('post', '/api/v1/facilities', admin, { name: 'Main', code: 'MAIN' })).body.id;
    f2 = (await call('post', '/api/v1/facilities', admin, { name: 'Annex', code: 'ANNEX' })).body.id;

    await staff('doc1', 'DOCTOR', [f1]);
    await staff('doc2', 'DOCTOR', [f1]);
    await staff('rec', 'RECEPTIONIST', [f1]);
    await staff('nurse', 'NURSE', [f1]);
    await staff('lab1', 'LAB_STAFF', [f1]);
    await staff('lab2', 'LAB_STAFF', [f1]);
    await staff('pharm', 'PHARMACIST', [f1]);
    await staff('annexNurse', 'NURSE', [f2]);

    for (const d of ['doc1', 'doc2']) {
      await call('put', `/api/v1/doctors/${id[d]}/schedules`, admin, {
        facilityId: f1, entries: [{ dayOfWeek: 3, start: '09:00', end: '17:00', slotMinutes: 15 }],
      }).expect(200);
    }
  });

  afterAll(async () => {
    await ctx.app.close();
  });

  describe('starting an encounter', () => {
    it('requires a checked-in patient and the appointment\'s own doctor', async () => {
      const p = await call('post', '/api/v1/patients', tok.rec, { fullName: 'Not Yet Here', dateOfBirth: '1990-01-01', gender: 'FEMALE', phone: `+91${phone++}` });
      const booked = await call('post', '/api/v1/appointments', tok.rec, { patientId: p.body.id, doctorId: id.doc1, facilityId: f1, startsAt: slotIso(slotCounter++) });
      await call('post', '/api/v1/encounters', tok.doc1, { appointmentId: booked.body.id }).expect(409); // still BOOKED

      const c = await checkedIn('doc1');
      await call('post', '/api/v1/encounters', tok.doc2, { appointmentId: c.appointmentId }).expect(403); // another doctor
      await call('post', '/api/v1/encounters', tok.rec, { appointmentId: c.appointmentId }).expect(403); // no clinical permission
      const ok = await call('post', '/api/v1/encounters', tok.doc1, { appointmentId: c.appointmentId });
      expect(ok.status).toBe(201);
      expect(ok.body.status).toBe('OPEN');

      const appt = await call('get', `/api/v1/appointments/${c.appointmentId}`, tok.rec);
      expect(appt.body.status).toBe('IN_CONSULTATION');

      const found = await call('get', `/api/v1/encounters/by-appointment/${c.appointmentId}`, tok.nurse);
      expect(found.status).toBe(200);
      expect(found.body.id).toBe(ok.body.id);
      await call('get', `/api/v1/encounters/by-appointment/${booked.body.id}`, tok.nurse).expect(404); // not started
      await call('get', `/api/v1/encounters/by-appointment/${c.appointmentId}`, tok.rec).expect(403);
      await call('post', '/api/v1/encounters', tok.doc1, { appointmentId: c.appointmentId }).expect(409); // only one per visit
    });
  });

  describe('vitals', () => {
    let enc: Awaited<ReturnType<typeof openEncounter>>;
    beforeAll(async () => {
      enc = await openEncounter('doc1');
    });

    it('lets a nurse record plausible readings and rejects implausible ones', async () => {
      const path = `/api/v1/encounters/${enc.encounterId}/vitals`;
      const ok = await call('post', path, tok.nurse, { systolic: 122, diastolic: 80, pulse: 72, temperatureC: 36.8, spo2: 98 });
      expect(ok.status).toBe(201);
      await call('post', path, tok.nurse, { systolic: 80, diastolic: 90 }).expect(400); // diastolic >= systolic
      await call('post', path, tok.nurse, { pulse: 900 }).expect(400);
      await call('post', path, tok.nurse, { spo2: 140 }).expect(400);
      await call('post', path, tok.nurse, {}).expect(400);
      await call('post', path, tok.rec, { pulse: 70 }).expect(403);
    });

    it('voids rather than edits, and only by the person who recorded it', async () => {
      const v = (await call('post', `/api/v1/encounters/${enc.encounterId}/vitals`, tok.nurse, { pulse: 300 })).body;
      await call('post', `/api/v1/vitals/${v.id}/void`, tok.doc1, { reason: 'wrong patient entered' }).expect(403);
      await call('post', `/api/v1/vitals/${v.id}/void`, tok.nurse, { reason: 'x' }).expect(400);
      const voided = await call('post', `/api/v1/vitals/${v.id}/void`, tok.nurse, { reason: 'entered on wrong patient' });
      expect(voided.status).toBe(200);
      expect(voided.body.voidedAt).toBeTruthy();
      await call('post', `/api/v1/vitals/${v.id}/void`, tok.nurse, { reason: 'entered on wrong patient' }).expect(409);

      const full = await call('get', `/api/v1/encounters/${enc.encounterId}`, tok.doc1).expect(200);
      const same = full.body.vitals.find((x: { id: string }) => x.id === v.id);
      expect(same.pulse).toBe(300); // original value retained for the record
      expect(same.voidReason).toBe('entered on wrong patient');
    });

    it('keeps another facility\'s staff out', async () => {
      await call('post', `/api/v1/encounters/${enc.encounterId}/vitals`, tok.annexNurse, { pulse: 70 }).expect(404);
      await call('get', `/api/v1/encounters/${enc.encounterId}`, tok.annexNurse).expect(404);
    });
  });

  describe('notes, diagnoses and amendments', () => {
    let enc: Awaited<ReturnType<typeof openEncounter>>;
    beforeAll(async () => {
      enc = await openEncounter('doc1');
    });

    it('separates consultation notes (doctor) from nursing notes (nurse)', async () => {
      await call('post', `/api/v1/encounters/${enc.encounterId}/notes`, tok.nurse, { text: 'x' }).expect(403);
      await call('post', `/api/v1/encounters/${enc.encounterId}/notes`, tok.doc2, { text: 'x' }).expect(403); // not their encounter
      await call('post', `/api/v1/encounters/${enc.encounterId}/notes`, tok.doc1, { text: 'Fever for 3 days.' }).expect(201);
      const n = await call('post', `/api/v1/encounters/${enc.encounterId}/nursing-notes`, tok.nurse, { text: 'Patient anxious, calmed.' });
      expect(n.status).toBe(201);
      expect(n.body.kind).toBe('NURSING');
      await call('post', `/api/v1/encounters/${enc.encounterId}/nursing-notes`, tok.doc1, { text: 'x' }).expect(403);
    });

    it('amends by inserting a new version and never overwriting the original', async () => {
      const original = (await call('post', `/api/v1/encounters/${enc.encounterId}/notes`, tok.doc1, { text: 'Cough, no fever.' })).body;
      await call('post', `/api/v1/clinical-notes/${original.id}/amend`, tok.doc1, { text: 'Cough, low-grade fever.', reason: 'x' }).expect(400);
      await call('post', `/api/v1/clinical-notes/${original.id}/amend`, tok.nurse, { text: 'hacked', reason: 'not the author' }).expect(403);

      const amended = await call('post', `/api/v1/clinical-notes/${original.id}/amend`, tok.doc1, { text: 'Cough, low-grade fever.', reason: 'Added missed symptom' });
      expect(amended.status).toBe(201);
      expect(amended.body.supersedesId).toBe(original.id);
      await call('post', `/api/v1/clinical-notes/${original.id}/amend`, tok.doc1, { text: 'again', reason: 'second amend of old' }).expect(409);

      const current = await call('get', `/api/v1/encounters/${enc.encounterId}`, tok.doc1);
      expect(current.body.notes.map((n: { id: string }) => n.id)).toContain(amended.body.id);
      expect(current.body.notes.map((n: { id: string }) => n.id)).not.toContain(original.id);

      const withHistory = await call('get', `/api/v1/encounters/${enc.encounterId}?includeHistory=true`, tok.doc1);
      const old = withHistory.body.notes.find((n: { id: string }) => n.id === original.id);
      expect(old.text).toBe('Cough, no fever.'); // untouched
      expect(old.supersededAt).toBeTruthy();
    });

    it('validates diagnoses and supports entered-in-error withdrawal', async () => {
      const path = `/api/v1/encounters/${enc.encounterId}/diagnoses`;
      await call('post', path, tok.doc1, { description: 'Viral URI', code: 'not a code', type: 'PRIMARY' }).expect(400);
      await call('post', path, tok.nurse, { description: 'Viral URI', type: 'PRIMARY' }).expect(403);
      const d = (await call('post', path, tok.doc1, { description: 'Viral upper respiratory infection', code: 'J06.9', type: 'PRIMARY' }).expect(201)).body;

      const withdrawn = await call('post', `/api/v1/diagnoses/${d.id}/amend`, tok.doc1, { enteredInError: true, reason: 'Recorded against the wrong visit' });
      expect(withdrawn.status).toBe(201);
      expect(withdrawn.body.enteredInError).toBe(true);
      expect(withdrawn.body.description).toBe(d.description); // carried over
    });

    it('records audit entries without clinical content', async () => {
      await call('get', `/api/v1/encounters/${enc.encounterId}`, tok.doc1).expect(200);
      const logs = await ctx.prisma.auditLog.findMany({ where: { tenantId: (await ctx.prisma.encounter.findUniqueOrThrow({ where: { id: enc.encounterId } })).tenantId } });
      expect(logs.some((l) => l.action === 'encounter.read' && l.resourceId === enc.encounterId)).toBe(true);
      const dump = JSON.stringify(logs);
      expect(dump).not.toContain('low-grade fever');
      expect(dump).not.toContain('Viral upper respiratory');
    });
  });

  describe('prescriptions, completion and the closed record', () => {
    it('creates prescriptions, blocks completion without a diagnosis, and closes the record', async () => {
      const enc = await openEncounter('doc2');
      const rxPath = `/api/v1/encounters/${enc.encounterId}/prescriptions`;
      const item = { medicineName: 'Paracetamol 500 mg', dose: '500 mg', frequency: 'TID', durationDays: 3, quantity: 9 };

      await call('post', rxPath, tok.doc2, { items: [] }).expect(400);
      await call('post', rxPath, tok.doc2, { items: [{ ...item, quantity: 0 }] }).expect(400);
      await call('post', rxPath, tok.doc2, { items: [{ ...item, inventoryItemId: '00000000-0000-4000-8000-000000000000' }] }).expect(400);
      await call('post', rxPath, tok.nurse, { items: [item] }).expect(403);
      const rx = await call('post', rxPath, tok.doc2, { items: [item] });
      expect(rx.status).toBe(201);
      expect(rx.body.status).toBe('ACTIVE');

      await call('post', `/api/v1/encounters/${enc.encounterId}/complete`, tok.doc2, {}).expect(409); // no diagnosis yet
      await call('post', `/api/v1/encounters/${enc.encounterId}/diagnoses`, tok.doc2, { description: 'Tension headache', type: 'PRIMARY' }).expect(201);
      await call('post', `/api/v1/encounters/${enc.encounterId}/complete`, tok.doc2, { followUpDate: '2030-05-01' }).expect(400); // in the past
      const done = await call('post', `/api/v1/encounters/${enc.encounterId}/complete`, tok.doc2, {
        followUpInstructions: 'Review in two weeks if symptoms persist.', followUpDate: '2030-05-29',
      });
      expect(done.status).toBe(200);
      expect(done.body.status).toBe('COMPLETED');

      const appt = await call('get', `/api/v1/appointments/${enc.appointmentId}`, tok.rec).expect(200);
      expect(appt.body.status).toBe('COMPLETED');
      expect(appt.body.history.map((h: { toStatus: string }) => h.toStatus)).toEqual(['BOOKED', 'CHECKED_IN', 'IN_CONSULTATION', 'COMPLETED']);

      // The record is closed to new entries...
      await call('post', `/api/v1/encounters/${enc.encounterId}/vitals`, tok.nurse, { pulse: 70 }).expect(409);
      await call('post', `/api/v1/encounters/${enc.encounterId}/diagnoses`, tok.doc2, { description: 'Another one', type: 'SECONDARY' }).expect(409);
      await call('post', rxPath, tok.doc2, { items: [item] }).expect(409);
      await call('post', '/api/v1/lab-orders', tok.doc2, { encounterId: enc.encounterId, tests: [{ testName: 'CBC' }] }).expect(409);
      await call('post', `/api/v1/encounters/${enc.encounterId}/complete`, tok.doc2, {}).expect(409);

      // ...but can still be corrected through an audited amendment.
      const dx = (await call('get', `/api/v1/encounters/${enc.encounterId}`, tok.doc2)).body.diagnoses[0];
      const amended = await call('post', `/api/v1/diagnoses/${dx.id}/amend`, tok.doc2, { description: 'Migraine without aura', reason: 'Refined after review' });
      expect(amended.status).toBe(201);
    });

    it('lets the doctor cancel an undispensed prescription only', async () => {
      const enc = await openEncounter('doc1');
      const rx = (await call('post', `/api/v1/encounters/${enc.encounterId}/prescriptions`, tok.doc1, {
        items: [{ medicineName: 'Cetirizine 10 mg', dose: '10 mg', frequency: 'OD', durationDays: 5, quantity: 5 }],
      })).body;
      await call('post', `/api/v1/prescriptions/${rx.id}/cancel`, tok.doc2, { reason: 'not mine' }).expect(403);
      const c = await call('post', `/api/v1/prescriptions/${rx.id}/cancel`, tok.doc1, { reason: 'Prescribed in error' });
      expect(c.status).toBe(200);
      expect(c.body.status).toBe('CANCELLED');
      await call('post', `/api/v1/prescriptions/${rx.id}/cancel`, tok.doc1, { reason: 'again again' }).expect(409);
    });
  });

  describe('patient history and isolation', () => {
    it('shows a patient\'s encounters to facility clinicians and hides them from other tenants', async () => {
      const enc = await openEncounter('doc1');
      const hist = await call('get', `/api/v1/patients/${enc.patientId}/encounters`, tok.doc1).expect(200);
      expect(hist.body.items.map((e: { id: string }) => e.id)).toContain(enc.encounterId);
      await call('get', `/api/v1/patients/${enc.patientId}/encounters`, tok.rec).expect(403); // reception has no clinical:read

      const zetaAdmin = (await tokensFor(ctx, 'admin@zeta-hospital.test', STRONG_PW, 'zeta-hospital')).accessToken;
      await call('post', '/api/v1/users', zetaAdmin, { email: 'doc@zeta.test', fullName: 'Zeta Doc', password: STRONG_PW, role: 'DOCTOR' }).expect(201);
      const zetaDoc = (await tokensFor(ctx, 'doc@zeta.test', STRONG_PW, 'zeta-hospital')).accessToken;
      await call('get', `/api/v1/encounters/${enc.encounterId}`, zetaDoc).expect(404);
      await call('get', `/api/v1/patients/${enc.patientId}/encounters`, zetaDoc).expect(404);
    });
  });

  describe('laboratory', () => {
    let enc: Awaited<ReturnType<typeof openEncounter>>;
    let orderId: string;

    beforeAll(async () => {
      enc = await openEncounter('doc1');
      const r = await call('post', '/api/v1/lab-orders', tok.doc1, {
        encounterId: enc.encounterId, tests: [{ testName: 'Hemoglobin', testCode: 'HB', priority: 'URGENT' }, { testName: 'Blood glucose (fasting)' }],
      });
      expect(r.status).toBe(201);
      orderId = r.body.items[0].id;
    });

    it('limits who can order and who can see results', async () => {
      await call('post', '/api/v1/lab-orders', tok.nurse, { encounterId: enc.encounterId, tests: [{ testName: 'CBC' }] }).expect(403);
      await call('post', '/api/v1/lab-orders', tok.doc2, { encounterId: enc.encounterId, tests: [{ testName: 'CBC' }] }).expect(403);
      const list = await call('get', `/api/v1/lab-orders?encounterId=${enc.encounterId}`, tok.lab1).expect(200);
      expect(list.body.total).toBe(2);
      expect(list.body.items[0].encounter.patient.uhid).toBeDefined();
    });

    it('enforces the sample → process → result → approve sequence', async () => {
      const base = `/api/v1/lab-orders/${orderId}`;
      await call('post', `${base}/result`, tok.lab1, { value: '13.2' }).expect(409); // sample not even collected
      await call('post', `${base}/approve`, tok.lab2).expect(409);
      await call('post', `${base}/collect-sample`, tok.doc1, {}).expect(403);
      await call('post', `${base}/collect-sample`, tok.lab1, {}).expect(200);
      await call('post', `${base}/collect-sample`, tok.lab1, {}).expect(409);
      await call('post', `${base}/start-processing`, tok.lab1, {}).expect(200);
      await call('post', `${base}/result`, tok.lab1, {}).expect(400);
      const r = await call('post', `${base}/result`, tok.lab1, { value: '13.2', unit: 'g/dL', referenceRange: '12-16', flag: 'NORMAL' });
      expect(r.status).toBe(201);
      expect(r.body.status).toBe('RESULT_ENTERED');
    });

    it('hides unapproved results from clinicians and requires a second person to approve', async () => {
      const base = `/api/v1/lab-orders/${orderId}`;
      const asDoctor = await call('get', base, tok.doc1).expect(200);
      expect(asDoctor.body.results).toEqual([]);
      const asLab = await call('get', base, tok.lab1).expect(200);
      expect(asLab.body.results).toHaveLength(1);

      await call('post', `${base}/approve`, tok.lab1).expect(403); // same person who entered it
      const ok = await call('post', `${base}/approve`, tok.lab2);
      expect(ok.status).toBe(200);
      expect(ok.body.status).toBe('APPROVED');

      const seen = await call('get', base, tok.doc1).expect(200);
      expect(seen.body.results[0].value).toBe('13.2');
      const viaEncounter = await call('get', `/api/v1/encounters/${enc.encounterId}`, tok.doc1).expect(200);
      expect(viaEncounter.body.labOrders.find((o: { id: string }) => o.id === orderId).results).toHaveLength(1);
    });

    it('amends an approved result without losing history and requires re-approval', async () => {
      const base = `/api/v1/lab-orders/${orderId}`;
      await call('post', `${base}/amend-result`, tok.lab1, { value: '12.9' }).expect(400); // reason required
      const a = await call('post', `${base}/amend-result`, tok.lab1, { value: '12.9', unit: 'g/dL', reason: 'Transcription error corrected' });
      expect(a.status).toBe(200);
      expect(a.body.status).toBe('RESULT_ENTERED');

      const asDoctor = await call('get', base, tok.doc1).expect(200);
      expect(asDoctor.body.results).toEqual([]); // withdrawn from clinicians until re-approved

      const rows = await ctx.prisma.labResult.findMany({ where: { labOrderId: orderId }, orderBy: { createdAt: 'asc' } });
      expect(rows).toHaveLength(2);
      expect(rows[0].value).toBe('13.2');
      expect(rows[0].supersededAt).toBeTruthy();
      expect(rows[1].amendmentReason).toBe('Transcription error corrected');

      await call('post', `${base}/approve`, tok.lab1).expect(403); // lab1 entered the correction
      await call('post', `${base}/approve`, tok.lab2).expect(200);
    });

    it('lets only the ordering doctor cancel, and only before a result exists', async () => {
      const second = (await call('get', `/api/v1/lab-orders?encounterId=${enc.encounterId}`, tok.lab1)).body.items.find((o: { testName: string }) => o.testName.startsWith('Blood glucose'));
      await call('post', `/api/v1/lab-orders/${second.id}/cancel`, tok.lab1, { reason: 'lab cancelling' }).expect(403);
      await call('post', `/api/v1/lab-orders/${second.id}/cancel`, tok.doc1, { reason: 'Test not needed' }).expect(200);
      await call('post', `/api/v1/lab-orders/${second.id}/collect-sample`, tok.lab1, {}).expect(409);
      await call('post', `/api/v1/lab-orders/${orderId}/cancel`, tok.doc1, { reason: 'Too late for this' }).expect(409);
    });

    it('enforces one live result per order at the database level', async () => {
      const tenantId = (await ctx.prisma.labOrder.findUniqueOrThrow({ where: { id: orderId } })).tenantId;
      await expect(
        ctx.prisma.labResult.create({ data: { tenantId, labOrderId: orderId, value: 'rogue', enteredById: id.lab1 } }),
      ).rejects.toThrow();
    });
  });
});
