import { STRONG_PW, SUPER, TestCtx, bearer, bootstrap, tokensFor } from './helpers';

// Fixture calendar (facility timezone Asia/Kolkata, UTC+5:30). Clock is frozen at Wed 2030-05-15 07:30 IST.
const WED = '2030-05-15';
const SLOT_0900 = '2030-05-15T03:30:00.000Z';
const SLOT_0930 = '2030-05-15T04:00:00.000Z';
const SLOT_1000 = '2030-05-15T04:30:00.000Z';
const SLOT_1030 = '2030-05-15T05:00:00.000Z';
const THU_0900 = '2030-05-16T03:30:00.000Z';

describe('Phase 3: patients, scheduling and OPD (e2e)', () => {
  let ctx: TestCtx;
  let superToken: string;
  let admin: string;
  let tenantId: string;
  let f1: string;
  let f2: string;
  const ids: Record<string, string> = {};
  const tok: Record<string, string> = {};
  let phoneSeq = 9000000000;

  const nextPhone = () => `+91${phoneSeq++}`;

  const post = (path: string, token: string, body?: object, headers: Record<string, string> = {}) =>
    ctx.http().post(path).set({ ...bearer(token), ...headers }).send(body);

  async function newPatient(token: string, name: string, overrides: object = {}) {
    const res = await post('/api/v1/patients', token, {
      fullName: name, dateOfBirth: '1985-03-10', gender: 'FEMALE', phone: nextPhone(), facilityId: f1, ...overrides,
    });
    expect(res.status).toBe(201);
    return res.body as { id: string; uhid: string };
  }

  async function staff(email: string, role: string, facilityIds: string[]) {
    const res = await post('/api/v1/users', admin, { email, fullName: `Staff ${role}`, password: STRONG_PW, role, facilityIds });
    expect(res.status).toBe(201);
    ids[email] = res.body.id;
    tok[email] = (await tokensFor(ctx, email, STRONG_PW, 'gamma-hospital')).accessToken;
  }

  beforeAll(async () => {
    ctx = await bootstrap();
    superToken = (await tokensFor(ctx, SUPER.email, SUPER.password)).accessToken;

    for (const code of ['gamma-hospital', 'delta-hospital']) {
      const r = await post('/api/v1/tenants', superToken, {
        name: code, code, admin: { email: `admin@${code}.test`, fullName: 'Admin', password: STRONG_PW },
      });
      expect(r.status).toBe(201);
      if (code === 'gamma-hospital') tenantId = r.body.id;
    }
    admin = (await tokensFor(ctx, 'admin@gamma-hospital.test', STRONG_PW, 'gamma-hospital')).accessToken;
    f1 = (await post('/api/v1/facilities', admin, { name: 'Main', code: 'MAIN' })).body.id;
    f2 = (await post('/api/v1/facilities', admin, { name: 'Annex', code: 'ANNEX' })).body.id;

    await staff('doc1@gamma.test', 'DOCTOR', [f1]);
    await staff('doc2@gamma.test', 'DOCTOR', [f1]);
    await staff('rec1@gamma.test', 'RECEPTIONIST', [f1]);
    await staff('rec2@gamma.test', 'RECEPTIONIST', [f2]);
    await staff('nurse@gamma.test', 'NURSE', [f1]);

    for (const d of ['doc1@gamma.test', 'doc2@gamma.test']) {
      const r = await ctx.http().put(`/api/v1/doctors/${ids[d]}/schedules`).set(bearer(admin)).send({
        facilityId: f1,
        entries: [
          { dayOfWeek: 3, start: '09:00', end: '11:00', slotMinutes: 30 },
          { dayOfWeek: 4, start: '09:00', end: '10:00', slotMinutes: 30 },
        ],
      });
      expect(r.status).toBe(200);
    }
  });

  afterAll(async () => {
    await ctx.app.close();
  });

  describe('patient registration', () => {
    it('mints sequential UHIDs per tenant', async () => {
      const a = await newPatient(tok['rec1@gamma.test'], 'Asha Verma');
      const b = await newPatient(tok['rec1@gamma.test'], 'Bimal Roy');
      expect(a.uhid).toMatch(/^UH\d{7}$/);
      expect(Number(b.uhid.slice(2))).toBe(Number(a.uhid.slice(2)) + 1);
    });

    it('never issues duplicate UHIDs under concurrent registration', async () => {
      const results = await Promise.all(
        Array.from({ length: 12 }, (_, i) =>
          post('/api/v1/patients', tok['rec1@gamma.test'], {
            fullName: `Concurrent Patient ${i}`, dateOfBirth: '1990-01-01', gender: 'MALE', phone: nextPhone(),
          }),
        ),
      );
      expect(results.every((r) => r.status === 201)).toBe(true);
      const uhids = results.map((r) => r.body.uhid);
      expect(new Set(uhids).size).toBe(12);
    });

    it('warns about likely duplicates and allows explicit confirmation', async () => {
      const phone = nextPhone();
      const base = { fullName: 'Chitra Nair', dateOfBirth: '1979-07-07', gender: 'FEMALE', phone };
      await post('/api/v1/patients', tok['rec1@gamma.test'], base).expect(201);

      const warn = await post('/api/v1/patients', tok['rec1@gamma.test'], { ...base, fullName: '  chitra   NAIR ' });
      expect(warn.status).toBe(409);
      expect(warn.body.code).toBe('POSSIBLE_DUPLICATE');
      expect(warn.body.candidates).toHaveLength(1);
      expect(warn.body.candidates[0].phone).toMatch(/^\*+\d{4}$/); // masked
      expect(JSON.stringify(warn.body)).not.toContain(phone);

      await post('/api/v1/patients', tok['rec1@gamma.test'], { ...base, confirmDuplicate: true }).expect(201);
    });

    it('does not take a record of another gender for the same patient (CRT_ABHA_116)', async () => {
      const phone = nextPhone();
      const base = { fullName: 'Kiran Desai', dateOfBirth: '1985-03-03', gender: 'FEMALE', phone };
      await post('/api/v1/patients', tok['rec1@gamma.test'], base).expect(201);
      // A critical field differs: a new UHID, with no duplicate warning.
      await post('/api/v1/patients', tok['rec1@gamma.test'], { ...base, gender: 'MALE' }).expect(201);
      // An undisclosed gender narrows nothing, so both records are offered.
      const warn = await post('/api/v1/patients', tok['rec1@gamma.test'], { ...base, gender: 'UNDISCLOSED' });
      expect(warn.status).toBe(409);
      expect(warn.body.candidates).toHaveLength(2);
    });

    it('validates input', async () => {
      const t = tok['rec1@gamma.test'];
      const ok = { fullName: 'Valid Name', dateOfBirth: '1990-01-01', gender: 'MALE', phone: nextPhone() };
      await post('/api/v1/patients', t, { ...ok, dateOfBirth: '2031-01-01' }).expect(400); // future vs frozen clock
      await post('/api/v1/patients', t, { ...ok, dateOfBirth: '1990-02-31' }).expect(400); // impossible date
      await post('/api/v1/patients', t, { ...ok, phone: 'abc' }).expect(400);
      await post('/api/v1/patients', t, { ...ok, gender: 'ROBOT' }).expect(400);
      await post('/api/v1/patients', t, { ...ok, uhid: 'UH0000001' }).expect(400); // client may not choose UHID
      await post('/api/v1/patients', t, { ...ok, facilityId: f2 }).expect(403); // not assigned to F2
    });

    it('enforces role permissions', async () => {
      const body = { fullName: 'Role Check', dateOfBirth: '1990-01-01', gender: 'MALE', phone: nextPhone() };
      await post('/api/v1/patients', tok['doc1@gamma.test'], body).expect(403);
      await post('/api/v1/patients', tok['nurse@gamma.test'], body).expect(403);
      await post('/api/v1/patients', admin, body).expect(403);
    });
  });

  describe('search, read and update', () => {
    let pid: string;
    let uhid: string;
    let otherTenantPatient: string;

    beforeAll(async () => {
      const p = await newPatient(tok['rec1@gamma.test'], 'Zebulon Quibble', { phone: '+919111222333' });
      pid = p.id;
      uhid = p.uhid;
      const deltaAdmin = (await tokensFor(ctx, 'admin@delta-hospital.test', STRONG_PW, 'delta-hospital')).accessToken;
      await post('/api/v1/users', deltaAdmin, { email: 'rec@delta.test', fullName: 'Delta Rec', password: STRONG_PW, role: 'RECEPTIONIST' }).expect(201);
      const dRec = (await tokensFor(ctx, 'rec@delta.test', STRONG_PW, 'delta-hospital')).accessToken;
      const dp = await post('/api/v1/patients', dRec, { fullName: 'Zebulon Quibble', dateOfBirth: '1985-03-10', gender: 'MALE', phone: '+919111222333' });
      expect(dp.status).toBe(201); // same person details in another tenant is NOT a duplicate
      otherTenantPatient = dp.body.id;
    });

    it('finds patients by UHID, phone prefix and name fragment, within the tenant only', async () => {
      const t = tok['rec1@gamma.test'];
      const byUhid = await ctx.http().get(`/api/v1/patients?q=${uhid.toLowerCase()}`).set(bearer(t)).expect(200);
      expect(byUhid.body.items.map((p: { id: string }) => p.id)).toEqual([pid]);

      const byPhone = await ctx.http().get('/api/v1/patients?q=%2B9191112').set(bearer(t)).expect(200);
      expect(byPhone.body.items.map((p: { id: string }) => p.id)).toEqual([pid]);

      const byName = await ctx.http().get('/api/v1/patients?q=QUIBB').set(bearer(t)).expect(200);
      expect(byName.body.total).toBe(1);
      expect(byName.body.items.map((p: { id: string }) => p.id)).not.toContain(otherTenantPatient);
    });

    it('rejects a too-short search term', async () => {
      await ctx.http().get('/api/v1/patients?q=a').set(bearer(tok['rec1@gamma.test'])).expect(400);
    });

    it("does not reveal another tenant's patient by ID", async () => {
      const t = tok['rec1@gamma.test'];
      await ctx.http().get(`/api/v1/patients/${otherTenantPatient}`).set(bearer(t)).expect(404);
      await ctx.http().patch(`/api/v1/patients/${otherTenantPatient}`).set(bearer(t)).send({ fullName: 'Hijacked' }).expect(404);
    });

    it('audits reads, and audits updates with field names but never values', async () => {
      await ctx.http().get(`/api/v1/patients/${pid}`).set(bearer(tok['doc1@gamma.test'])).expect(200);
      const upd = await ctx.http().patch(`/api/v1/patients/${pid}`).set(bearer(tok['rec1@gamma.test'])).send({ address: '12 Secret Lane', phone: '+919555000111' });
      expect(upd.status).toBe(200);

      const logs = await ctx.prisma.auditLog.findMany({ where: { resourceId: pid } });
      expect(logs.map((l) => l.action)).toEqual(expect.arrayContaining(['patient.register', 'patient.read', 'patient.update']));
      const dump = JSON.stringify(logs);
      expect(dump).not.toContain('Secret Lane');
      expect(dump).not.toContain('9555000111');
      expect(logs.find((l) => l.action === 'patient.update')?.metadata).toEqual({ fields: 'address,phone' });
    });

    it('limits who may edit demographics', async () => {
      await ctx.http().patch(`/api/v1/patients/${pid}`).set(bearer(tok['nurse@gamma.test'])).send({ address: 'x' }).expect(403);
      await ctx.http().patch(`/api/v1/patients/${pid}`).set(bearer(tok['doc1@gamma.test'])).send({ address: 'x' }).expect(403);
      await ctx.http().patch(`/api/v1/patients/${pid}`).set(bearer(tok['rec1@gamma.test'])).send({}).expect(400);
    });
  });

  describe('schedules and availability', () => {
    it('only schedule managers can change schedules; overlapping windows are rejected', async () => {
      const body = { facilityId: f1, entries: [{ dayOfWeek: 1, start: '09:00', end: '12:00', slotMinutes: 30 }] };
      await ctx.http().put(`/api/v1/doctors/${ids['doc1@gamma.test']}/schedules`).set(bearer(tok['rec1@gamma.test'])).send(body).expect(403);

      const overlap = { facilityId: f1, entries: [
        { dayOfWeek: 1, start: '09:00', end: '12:00', slotMinutes: 30 },
        { dayOfWeek: 1, start: '11:00', end: '13:00', slotMinutes: 30 },
      ] };
      await ctx.http().put(`/api/v1/doctors/${ids['doc1@gamma.test']}/schedules`).set(bearer(admin)).send(overlap).expect(400);
      await ctx.http().put(`/api/v1/doctors/${ids['doc1@gamma.test']}/schedules`).set(bearer(admin))
        .send({ facilityId: f1, entries: [{ dayOfWeek: 1, start: '9:00', end: '12:00', slotMinutes: 30 }] }).expect(400);
    });

    it('lists facility doctors and computes slot availability', async () => {
      const docs = await ctx.http().get(`/api/v1/doctors?facilityId=${f1}`).set(bearer(tok['rec1@gamma.test'])).expect(200);
      expect(docs.body.items.map((d: { id: string }) => d.id).sort()).toEqual([ids['doc1@gamma.test'], ids['doc2@gamma.test']].sort());

      const av = await ctx.http().get(`/api/v1/doctors/${ids['doc1@gamma.test']}/availability?facilityId=${f1}&date=${WED}`).set(bearer(tok['rec1@gamma.test'])).expect(200);
      expect(av.body.slots.map((s: { startsAt: string }) => s.startsAt)).toEqual([SLOT_0900, SLOT_0930, SLOT_1000, SLOT_1030]);
      expect(av.body.slots.every((s: { available: boolean }) => s.available)).toBe(true);
    });
  });

  describe('booking and conflicts', () => {
    let p1: string;
    let p2: string;
    let p3: string;

    beforeAll(async () => {
      p1 = (await newPatient(tok['rec1@gamma.test'], 'Book Patient One')).id;
      p2 = (await newPatient(tok['rec1@gamma.test'], 'Book Patient Two')).id;
      p3 = (await newPatient(tok['rec1@gamma.test'], 'Book Patient Three')).id;
    });

    const book = (patientId: string, doctor: string, startsAt: string, headers: Record<string, string> = {}, token = tok['rec1@gamma.test']) =>
      post('/api/v1/appointments', token, { patientId, doctorId: ids[doctor], facilityId: f1, startsAt }, headers);

    it('books a slot and records history', async () => {
      const res = await book(p1, 'doc1@gamma.test', SLOT_0900).expect(201);
      expect(res.body.status).toBe('BOOKED');
      expect(res.body.endsAt).toBe(SLOT_0930);
      const full = await ctx.http().get(`/api/v1/appointments/${res.body.id}`).set(bearer(tok['rec1@gamma.test'])).expect(200);
      expect(full.body.history.map((h: { toStatus: string }) => h.toStatus)).toEqual(['BOOKED']);

      const av = await ctx.http().get(`/api/v1/doctors/${ids['doc1@gamma.test']}/availability?facilityId=${f1}&date=${WED}`).set(bearer(tok['rec1@gamma.test']));
      expect(av.body.slots[0].available).toBe(false);
    });

    it('rejects a taken slot, and a patient double-booked at the same time', async () => {
      await book(p2, 'doc1@gamma.test', SLOT_0900).expect(409);
      await book(p1, 'doc2@gamma.test', SLOT_0900).expect(409); // same patient, different doctor, same instant
      await book(p2, 'doc2@gamma.test', SLOT_0900).expect(201); // different patient, different doctor is fine
    });

    it('rejects off-grid, out-of-window, past and unscheduled-day times', async () => {
      await book(p3, 'doc1@gamma.test', '2030-05-15T04:10:00.000Z').expect(400);
      await book(p3, 'doc1@gamma.test', '2030-05-15T05:30:00.000Z').expect(400); // 11:00 = end of window
      await book(p3, 'doc1@gamma.test', '2030-05-15T01:00:00.000Z').expect(400); // before now
      await book(p3, 'doc1@gamma.test', '2030-05-17T03:30:00.000Z').expect(400); // Friday, no schedule
      await book(p3, 'doc1@gamma.test', 'not-a-date').expect(400);
    });

    it('resolves a concurrent race for one slot to exactly one winner', async () => {
      const patients = await Promise.all(Array.from({ length: 5 }, (_, i) => newPatient(tok['rec1@gamma.test'], `Racer Number${i}`)));
      const results = await Promise.all(patients.map((p) => book(p.id, 'doc1@gamma.test', SLOT_1000)));
      const codes = results.map((r) => r.status).sort();
      expect(codes).toEqual([201, 409, 409, 409, 409]);
      expect(await ctx.prisma.appointment.count({ where: { doctorId: ids['doc1@gamma.test'], startsAt: new Date(SLOT_1000) } })).toBe(1);
    });

    it('is idempotent for retried requests and rejects key reuse with different content', async () => {
      const key = 'idem-key-booking-0001';
      const first = await book(p3, 'doc2@gamma.test', SLOT_1030, { 'idempotency-key': key }).expect(201);
      const retry = await book(p3, 'doc2@gamma.test', SLOT_1030, { 'idempotency-key': key });
      expect(retry.status).toBe(201);
      expect(retry.body.id).toBe(first.body.id);
      await book(p3, 'doc2@gamma.test', SLOT_1000, { 'idempotency-key': key }).expect(409);
      await book(p3, 'doc2@gamma.test', SLOT_1000, { 'idempotency-key': 'short' }).expect(400);
    });

    it('enforces facility scoping and role permissions', async () => {
      // rec2 works at the Annex only.
      await book(p1, 'doc1@gamma.test', THU_0900, {}, tok['rec2@gamma.test']).expect(403);
      const listed = await ctx.http().get('/api/v1/appointments').set(bearer(tok['rec2@gamma.test'])).expect(200);
      expect(listed.body.total).toBe(0);

      const existing = await ctx.prisma.appointment.findFirstOrThrow({ where: { tenantId } });
      await ctx.http().get(`/api/v1/appointments/${existing.id}`).set(bearer(tok['rec2@gamma.test'])).expect(404);
      await ctx.http().post(`/api/v1/appointments/${existing.id}/cancel`).set(bearer(tok['rec2@gamma.test'])).send({ reason: 'x' }).expect(404);

      await book(p1, 'doc1@gamma.test', THU_0900, {}, tok['doc1@gamma.test']).expect(403); // doctors don't book
      await book(p1, 'doc1@gamma.test', THU_0900, {}, tok['nurse@gamma.test']).expect(403);
      const adminList = await ctx.http().get('/api/v1/appointments').set(bearer(admin)).expect(200);
      expect(adminList.body.total).toBeGreaterThan(0); // hospital admin is tenant-wide
    });

    it('reschedules with optimistic concurrency and conflict detection', async () => {
      const a = (await book(p2, 'doc1@gamma.test', THU_0900).expect(201)).body;
      const t = tok['rec1@gamma.test'];
      const moved = await ctx.http().patch(`/api/v1/appointments/${a.id}`).set(bearer(t)).send({ startsAt: '2030-05-16T04:00:00.000Z', version: a.version });
      expect(moved.status).toBe(200);
      expect(moved.body.version).toBe(a.version + 1);

      // Stale version (another user already changed it).
      await ctx.http().patch(`/api/v1/appointments/${a.id}`).set(bearer(t)).send({ startsAt: THU_0900, version: a.version }).expect(409);
      // Target slot already taken by doc1's other patient.
      await book(p3, 'doc1@gamma.test', SLOT_0930).expect(201);
      await ctx.http().patch(`/api/v1/appointments/${a.id}`).set(bearer(t)).send({ startsAt: SLOT_0930, version: moved.body.version }).expect(409);
    });

    it('cancels once, frees the slot, and blocks further transitions', async () => {
      const t = tok['rec1@gamma.test'];
      const patient = await newPatient(t, 'Cancel Candidate');
      const a = (await book(patient.id, 'doc2@gamma.test', '2030-05-16T04:00:00.000Z').expect(201)).body;
      await post(`/api/v1/appointments/${a.id}/cancel`, t, {}).expect(400); // reason required
      const c = await post(`/api/v1/appointments/${a.id}/cancel`, t, { reason: 'Patient called' }).expect(200);
      expect(c.body.status).toBe('CANCELLED');
      await post(`/api/v1/appointments/${a.id}/cancel`, t, { reason: 'again' }).expect(409);
      await post(`/api/v1/appointments/${a.id}/check-in`, t).expect(409);
      await ctx.http().patch(`/api/v1/appointments/${a.id}`).set(bearer(t)).send({ startsAt: THU_0900, version: c.body.version }).expect(409);

      const other = await newPatient(t, 'Slot Taker');
      await book(other.id, 'doc2@gamma.test', '2030-05-16T04:00:00.000Z').expect(201); // freed slot reusable
    });
  });

  describe('OPD flow: check-in, tokens and queue', () => {
    let queuePatients: { id: string }[];
    let appts: { id: string }[];

    beforeAll(async () => {
      // doc2 is untouched on Wed 09:30 and 10:00.
      queuePatients = await Promise.all(['Queue Alpha', 'Queue Bravo', 'Queue Charlie'].map((n) => newPatient(tok['rec1@gamma.test'], n)));
      appts = [];
      for (const [i, slot] of [SLOT_0930, SLOT_1000].entries()) {
        const r = await post('/api/v1/appointments', tok['rec1@gamma.test'], {
          patientId: queuePatients[i].id, doctorId: ids['doc2@gamma.test'], facilityId: f1, startsAt: slot,
        }).expect(201);
        appts.push(r.body);
      }
    });

    it('allows check-in only on the appointment day', async () => {
      const tomorrow = await newPatient(tok['rec1@gamma.test'], 'Tomorrow Visitor');
      const a = (await post('/api/v1/appointments', tok['rec1@gamma.test'], {
        patientId: tomorrow.id, doctorId: ids['doc2@gamma.test'], facilityId: f1, startsAt: THU_0900,
      }).expect(201)).body;
      await post(`/api/v1/appointments/${a.id}/check-in`, tok['rec1@gamma.test']).expect(409);
    });

    it('issues sequential tokens per doctor/day and lists the queue in order', async () => {
      const t = tok['rec1@gamma.test'];
      // Check in out of booking order: the second booking arrives first.
      const first = await post(`/api/v1/appointments/${appts[1].id}/check-in`, t).expect(200);
      const second = await post(`/api/v1/appointments/${appts[0].id}/check-in`, t).expect(200);
      expect(first.body.tokenNumber).toBe(1);
      expect(second.body.tokenNumber).toBe(2);
      await post(`/api/v1/appointments/${appts[0].id}/check-in`, t).expect(409); // not twice

      const q = await ctx.http().get(`/api/v1/appointments/queue/today?facilityId=${f1}&doctorId=${ids['doc2@gamma.test']}`).set(bearer(t)).expect(200);
      expect(q.body.date).toBe(WED);
      expect(q.body.items.map((i: { tokenNumber: number }) => i.tokenNumber)).toEqual([1, 2]);
      expect(Object.keys(q.body.items[0].patient).sort()).toEqual(['fullName', 'id', 'uhid']); // minimal PHI in queue
    });

    it('lets only the assigned doctor start a consultation, and only from CHECKED_IN', async () => {
      await post(`/api/v1/appointments/${appts[1].id}/start`, tok['doc1@gamma.test']).expect(403);
      await post(`/api/v1/appointments/${appts[1].id}/start`, tok['rec1@gamma.test']).expect(403);
      const s = await post(`/api/v1/appointments/${appts[1].id}/start`, tok['doc2@gamma.test']).expect(200);
      expect(s.body.status).toBe('IN_CONSULTATION');
      await post(`/api/v1/appointments/${appts[1].id}/start`, tok['doc2@gamma.test']).expect(409);
      await post(`/api/v1/appointments/${appts[1].id}/cancel`, tok['rec1@gamma.test'], { reason: 'nope' }).expect(409); // cannot cancel mid-consult
    });

    it('allows no-show only after the slot time', async () => {
      const p = await newPatient(tok['rec1@gamma.test'], 'Maybe Absent');
      const a = (await post('/api/v1/appointments', tok['rec1@gamma.test'], {
        patientId: p.id, doctorId: ids['doc1@gamma.test'], facilityId: f1, startsAt: THU_0900,
      }).expect(201)).body;
      await post(`/api/v1/appointments/${a.id}/no-show`, tok['rec1@gamma.test']).expect(409);

      ctx.clock.current = new Date('2030-05-16T05:30:00.000Z');
      const r = await post(`/api/v1/appointments/${a.id}/no-show`, tok['rec1@gamma.test']);
      ctx.clock.current = new Date('2030-05-15T02:00:00.000Z');
      expect(r.status).toBe(200);
      expect(r.body.status).toBe('NO_SHOW');
    });

    it('keeps the full status trail', async () => {
      const full = await ctx.http().get(`/api/v1/appointments/${appts[1].id}`).set(bearer(tok['rec1@gamma.test'])).expect(200);
      expect(full.body.history.map((h: { toStatus: string }) => h.toStatus)).toEqual(['BOOKED', 'CHECKED_IN', 'IN_CONSULTATION']);
    });
  });
});
