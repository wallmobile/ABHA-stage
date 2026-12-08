import { STRONG_PW, SUPER, TestCtx, bearer, bootstrap, tokensFor } from './helpers';

// Clock frozen at Wed 2030-05-15 07:30 IST (date 2030-05-15).
const BASE_SLOT = Date.parse('2030-05-15T03:30:00.000Z');
const slotIso = (i: number) => new Date(BASE_SLOT + i * 15 * 60_000).toISOString();

describe('Phase 4b: pharmacy, inventory and billing (e2e)', () => {
  let ctx: TestCtx;
  let admin: string;
  let f1: string;
  let f2: string;
  const tok: Record<string, string> = {};
  const id: Record<string, string> = {};
  let slot = 0;
  let phone = 9200000000;

  const call = (method: 'get' | 'post' | 'patch' | 'put', path: string, token: string, body?: object, headers: Record<string, string> = {}) => {
    const r = ctx.http()[method](path).set({ ...bearer(token), ...headers });
    return body === undefined ? r : r.send(body);
  };

  async function staff(key: string, role: string, facilityIds: string[]) {
    const email = `${key}@thy.test`;
    const r = await call('post', '/api/v1/users', admin, { email, fullName: `Staff ${key}`, password: STRONG_PW, role, facilityIds });
    expect(r.status).toBe(201);
    id[key] = r.body.id;
    tok[key] = (await tokensFor(ctx, email, STRONG_PW, 'theta-hospital')).accessToken;
  }

  async function newPatient() {
    const p = await call('post', '/api/v1/patients', tok.rec, {
      fullName: `Billing Patient ${phone}`, dateOfBirth: '1975-05-05', gender: 'FEMALE', phone: `+91${phone++}`, facilityId: f1,
    });
    expect(p.status).toBe(201);
    return p.body.id as string;
  }

  /** Opens an encounter and writes a prescription; returns ids. */
  async function prescription(items: object[]) {
    const patientId = await newPatient();
    const a = await call('post', '/api/v1/appointments', tok.rec, { patientId, doctorId: id.doc, facilityId: f1, startsAt: slotIso(slot++) });
    expect(a.status).toBe(201);
    await call('post', `/api/v1/appointments/${a.body.id}/check-in`, tok.rec, {}).expect(200);
    const e = await call('post', '/api/v1/encounters', tok.doc, { appointmentId: a.body.id }).expect(201);
    const rx = await call('post', `/api/v1/encounters/${e.body.id}/prescriptions`, tok.doc, { items }).expect(201);
    return { patientId, encounterId: e.body.id as string, rx: rx.body as { id: string; items: { id: string }[] } };
  }

  const stockOf = async (batchId: string) => (await ctx.prisma.stockBatch.findUniqueOrThrow({ where: { id: batchId } })).quantityOnHand;

  beforeAll(async () => {
    ctx = await bootstrap();
    const superToken = (await tokensFor(ctx, SUPER.email, SUPER.password)).accessToken;
    await call('post', '/api/v1/tenants', superToken, {
      name: 'theta', code: 'theta-hospital', admin: { email: 'admin@theta.test', fullName: 'Admin', password: STRONG_PW },
    }).expect(201);
    admin = (await tokensFor(ctx, 'admin@theta.test', STRONG_PW, 'theta-hospital')).accessToken;
    f1 = (await call('post', '/api/v1/facilities', admin, { name: 'Main', code: 'MAIN' })).body.id;
    f2 = (await call('post', '/api/v1/facilities', admin, { name: 'Annex', code: 'ANNEX' })).body.id;

    await staff('doc', 'DOCTOR', [f1]);
    await staff('rec', 'RECEPTIONIST', [f1]);
    await staff('pharm', 'PHARMACIST', [f1]);
    await staff('pharm2', 'PHARMACIST', [f1]);
    await staff('annexPharm', 'PHARMACIST', [f2]);
    await staff('bill1', 'BILLING_STAFF', [f1]);
    await staff('bill2', 'BILLING_STAFF', [f1]);
    await call('put', `/api/v1/doctors/${id.doc}/schedules`, admin, {
      facilityId: f1, entries: [{ dayOfWeek: 3, start: '09:00', end: '17:00', slotMinutes: 15 }],
    }).expect(200);
  });

  afterAll(async () => {
    await ctx.app.close();
  });

  describe('catalogue and stock', () => {
    let med: string;

    it('lets pharmacists manage the catalogue and doctors only read it', async () => {
      const create = await call('post', '/api/v1/pharmacy/medicines', tok.pharm, { name: 'Amoxicillin', strength: '500 mg', form: 'Capsule', reorderLevel: 20, unitPrice: 800 });
      expect(create.status).toBe(201);
      med = create.body.id;
      await call('post', '/api/v1/pharmacy/medicines', tok.pharm, { name: 'amoxicillin', strength: '500 mg', form: 'Capsule' }).expect(201); // case differs: distinct row
      await call('post', '/api/v1/pharmacy/medicines', tok.pharm, { name: 'Amoxicillin', strength: '500 mg', form: 'Capsule' }).expect(409);
      await call('post', '/api/v1/pharmacy/medicines', tok.doc, { name: 'Nope Drug' }).expect(403);
      const list = await call('get', '/api/v1/pharmacy/medicines?q=amox', tok.doc).expect(200);
      expect(list.body.total).toBeGreaterThanOrEqual(1);
      await call('get', '/api/v1/pharmacy/medicines', tok.rec).expect(403);
    });

    it('receives stock with expiry tracking and rejects bad lots', async () => {
      const path = '/api/v1/pharmacy/stock/receipts';
      await call('post', path, tok.pharm, { facilityId: f1, inventoryItemId: med, batchNumber: 'OLD1', expiryDate: '2030-05-14', quantity: 10 }).expect(400); // expired
      await call('post', path, tok.pharm, { facilityId: f1, inventoryItemId: med, batchNumber: 'B1', expiryDate: '2030-12-31', quantity: 0 }).expect(400);
      await call('post', path, tok.annexPharm, { facilityId: f1, inventoryItemId: med, batchNumber: 'B1', expiryDate: '2030-12-31', quantity: 5 }).expect(403);

      const first = await call('post', path, tok.pharm, { facilityId: f1, inventoryItemId: med, batchNumber: 'B1', expiryDate: '2030-12-31', quantity: 30 });
      expect(first.status).toBe(201);
      const topUp = await call('post', path, tok.pharm, { facilityId: f1, inventoryItemId: med, batchNumber: 'B1', expiryDate: '2030-12-31', quantity: 10 });
      expect(topUp.body.id).toBe(first.body.id);
      expect(topUp.body.quantityOnHand).toBe(40);
      await call('post', path, tok.pharm, { facilityId: f1, inventoryItemId: med, batchNumber: 'B1', expiryDate: '2031-06-30', quantity: 1 }).expect(409); // same lot, different expiry
    });

    it('adjusts stock atomically, refuses negatives and keeps a movement ledger', async () => {
      const batch = await ctx.prisma.stockBatch.findFirstOrThrow({ where: { inventoryItemId: med } });
      await call('post', '/api/v1/pharmacy/stock/adjustments', tok.pharm, { batchId: batch.id, delta: -5 }).expect(400); // reason required
      await call('post', '/api/v1/pharmacy/stock/adjustments', tok.pharm, { batchId: batch.id, delta: -500, reason: 'Count correction' }).expect(409);
      await call('post', '/api/v1/pharmacy/stock/adjustments', tok.pharm, { batchId: batch.id, delta: 0, reason: 'No change' }).expect(400);
      const ok = await call('post', '/api/v1/pharmacy/stock/adjustments', tok.pharm, { batchId: batch.id, delta: -5, reason: 'Damaged in storage' });
      expect(ok.status).toBe(201);
      expect(ok.body.quantityOnHand).toBe(35);

      const mv = await call('get', `/api/v1/pharmacy/stock-movements?facilityId=${f1}`, tok.pharm).expect(200);
      const sum = mv.body.items.reduce((s: number, m: { quantityDelta: number }) => s + m.quantityDelta, 0);
      expect(sum).toBe(35); // 30 + 10 - 5: the ledger reconciles with the batch
    });

    it('reports low stock and expiry warnings', async () => {
      const low = await call('get', `/api/v1/pharmacy/low-stock?facilityId=${f1}`, tok.pharm).expect(200);
      expect(low.body.items.map((i: { name: string }) => i.name)).toContain('amoxicillin'); // 0 on hand, reorderLevel 0
      expect(low.body.items.map((i: { id: string }) => i.id)).not.toContain(med); // 35 on hand vs level 20

      await call('post', '/api/v1/pharmacy/stock/receipts', tok.pharm, { facilityId: f1, inventoryItemId: med, batchNumber: 'NEAR', expiryDate: '2030-06-01', quantity: 3 }).expect(201);
      const batches = await call('get', `/api/v1/pharmacy/batches?facilityId=${f1}&inventoryItemId=${med}`, tok.pharm).expect(200);
      const near = batches.body.items.find((b: { batchNumber: string }) => b.batchNumber === 'NEAR');
      expect(near.nearExpiry).toBe(true);
      expect(near.expired).toBe(false);
      // Earliest expiry is listed first.
      expect(batches.body.items[0].batchNumber).toBe('NEAR');
    });
  });

  describe('dispensing', () => {
    let med: string;
    let b1: string;
    let b2: string;

    beforeAll(async () => {
      med = (await call('post', '/api/v1/pharmacy/medicines', tok.pharm, { name: 'Metformin', strength: '500 mg', form: 'Tablet' })).body.id;
      // Received later-expiring first: dispensing must still use the earliest expiry (FEFO).
      b1 = (await call('post', '/api/v1/pharmacy/stock/receipts', tok.pharm, { facilityId: f1, inventoryItemId: med, batchNumber: 'MET-LATE', expiryDate: '2030-12-31', quantity: 5 })).body.id;
      b2 = (await call('post', '/api/v1/pharmacy/stock/receipts', tok.pharm, { facilityId: f1, inventoryItemId: med, batchNumber: 'MET-SOON', expiryDate: '2030-07-01', quantity: 5 })).body.id;
    });

    const item = (quantity: number, inventoryItemId?: string) => ({
      medicineName: 'Metformin 500 mg', inventoryItemId, dose: '500 mg', frequency: 'BD', durationDays: 10, quantity,
    });

    it('dispenses earliest-expiry stock first, in parts, until complete', async () => {
      const { rx } = await prescription([item(9, med)]);
      const list = await call('get', `/api/v1/prescriptions?facilityId=${f1}`, tok.pharm).expect(200);
      expect(list.body.items.map((r: { id: string }) => r.id)).toContain(rx.id);

      const first = await call('post', `/api/v1/prescriptions/${rx.id}/dispense`, tok.pharm, {
        lines: [{ prescriptionItemId: rx.items[0].id, inventoryItemId: med, quantity: 7 }],
      });
      expect(first.status).toBe(201);
      expect(await stockOf(b2)).toBe(0); // MET-SOON drained first
      expect(await stockOf(b1)).toBe(3); // then 2 from MET-LATE
      expect((await call('get', `/api/v1/prescriptions/${rx.id}`, tok.pharm)).body.status).toBe('PARTIALLY_DISPENSED');

      await call('post', `/api/v1/prescriptions/${rx.id}/dispense`, tok.pharm, {
        lines: [{ prescriptionItemId: rx.items[0].id, inventoryItemId: med, quantity: 3 }],
      }).expect(409); // only 2 remain on the prescription
      await call('post', `/api/v1/prescriptions/${rx.id}/dispense`, tok.pharm, {
        lines: [{ prescriptionItemId: rx.items[0].id, inventoryItemId: med, quantity: 2 }],
      }).expect(201);
      const done = await call('get', `/api/v1/prescriptions/${rx.id}`, tok.pharm).expect(200);
      expect(done.body.status).toBe('DISPENSED');
      expect(done.body.items[0].remainingQuantity).toBe(0);
      await call('post', `/api/v1/prescriptions/${rx.id}/dispense`, tok.pharm, {
        lines: [{ prescriptionItemId: rx.items[0].id, inventoryItemId: med, quantity: 1 }],
      }).expect(409);
    });

    it('refuses wrong medicines, insufficient stock, cancelled and partly-dispensed cancellations', async () => {
      const other = (await call('post', '/api/v1/pharmacy/medicines', tok.pharm, { name: 'Ibuprofen', strength: '400 mg', form: 'Tablet' })).body.id;
      const wrong = await prescription([item(2, med)]);
      await call('post', `/api/v1/prescriptions/${wrong.rx.id}/dispense`, tok.pharm, {
        lines: [{ prescriptionItemId: wrong.rx.items[0].id, inventoryItemId: other, quantity: 1 }],
      }).expect(400); // not the prescribed medicine

      const noStock = await prescription([item(1, other)]);
      await call('post', `/api/v1/prescriptions/${noStock.rx.id}/dispense`, tok.pharm, {
        lines: [{ prescriptionItemId: noStock.rx.items[0].id, inventoryItemId: other, quantity: 1 }],
      }).expect(409);
      expect((await ctx.prisma.dispensingRecord.count({ where: { prescriptionId: noStock.rx.id } }))).toBe(0); // rolled back

      await call('post', `/api/v1/prescriptions/${noStock.rx.id}/cancel`, tok.doc, { reason: 'Changed the plan' }).expect(200);
      await call('post', `/api/v1/prescriptions/${noStock.rx.id}/dispense`, tok.pharm, {
        lines: [{ prescriptionItemId: noStock.rx.items[0].id, inventoryItemId: other, quantity: 1 }],
      }).expect(409);

      await call('post', '/api/v1/pharmacy/stock/receipts', tok.pharm, { facilityId: f1, inventoryItemId: other, batchNumber: 'IBU1', expiryDate: '2030-12-31', quantity: 10 }).expect(201);
      const part = await prescription([item(4, other)]);
      await call('post', `/api/v1/prescriptions/${part.rx.id}/dispense`, tok.pharm, {
        lines: [{ prescriptionItemId: part.rx.items[0].id, inventoryItemId: other, quantity: 1 }],
      }).expect(201);
      await call('post', `/api/v1/prescriptions/${part.rx.id}/cancel`, tok.doc, { reason: 'Too late to cancel' }).expect(409);
    });

    it('never dispenses expired stock', async () => {
      const exp = (await call('post', '/api/v1/pharmacy/medicines', tok.pharm, { name: 'Shortlife', strength: '1 mg', form: 'Tablet' })).body.id;
      await call('post', '/api/v1/pharmacy/stock/receipts', tok.pharm, { facilityId: f1, inventoryItemId: exp, batchNumber: 'SHORT', expiryDate: '2030-05-20', quantity: 5 }).expect(201);
      const { rx } = await prescription([{ ...item(1, exp), medicineName: 'Shortlife 1 mg' }]);

      const realNow = ctx.clock.current;
      ctx.clock.current = new Date('2030-05-21T05:00:00.000Z');
      try {
        await call('post', `/api/v1/prescriptions/${rx.id}/dispense`, tok.pharm, {
          lines: [{ prescriptionItemId: rx.items[0].id, inventoryItemId: exp, quantity: 1 }],
        }).expect(409);
      } finally {
        ctx.clock.current = realNow;
      }
    });

    it('refuses an impossible expiry date instead of moving it to another day', async () => {
      const path = '/api/v1/pharmacy/stock/receipts';
      const m = (await call('post', '/api/v1/pharmacy/medicines', tok.pharm, { name: 'Datecheck', strength: '5 mg', form: 'Tablet' })).body.id;
      for (const bad of ['2031-02-31', '2031-04-31', '2031-13-01', '2031-00-10']) {
        const r = await call('post', path, tok.pharm, { facilityId: f1, inventoryItemId: m, batchNumber: `BAD-${bad}`, expiryDate: bad, quantity: 1 });
        expect(r.status).toBe(400);
      }
      const ok = await call('post', path, tok.pharm, { facilityId: f1, inventoryItemId: m, batchNumber: 'LEAP', expiryDate: '2032-02-29', quantity: 1 }).expect(201);
      expect(ok.body.expiryDate.slice(0, 10)).toBe('2032-02-29');
    });

    it('treats stock as expired from midnight in the facility time zone, not UTC', async () => {
      const m = (await call('post', '/api/v1/pharmacy/medicines', tok.pharm, { name: 'Midnightol', strength: '2 mg', form: 'Tablet' })).body.id;
      await call('post', '/api/v1/pharmacy/stock/receipts', tok.pharm, { facilityId: f1, inventoryItemId: m, batchNumber: 'MID', expiryDate: '2030-05-25', quantity: 5 }).expect(201);
      const { rx } = await prescription([{ ...item(1, m), medicineName: 'Midnightol 2 mg' }]);
      const batch = async () => (await call('get', `/api/v1/pharmacy/batches?facilityId=${f1}&inventoryItemId=${m}`, tok.pharm).expect(200)).body.items[0];
      const onHand = async () => (await call('get', `/api/v1/pharmacy/medicines?facilityId=${f1}&q=Midnightol`, tok.pharm).expect(200)).body.items[0].onHand;

      const realNow = ctx.clock.current;
      try {
        // 25 May, 22:30 IST: the last evening it is good.
        ctx.clock.current = new Date('2030-05-25T17:00:00.000Z');
        expect((await batch()).expired).toBe(false);
        expect(await onHand()).toBe(5);
        // 26 May, 00:30 IST, though still 25 May in UTC: expired.
        ctx.clock.current = new Date('2030-05-25T19:00:00.000Z');
        expect((await batch()).expired).toBe(true);
        expect(await onHand()).toBe(0);
        await call('post', `/api/v1/prescriptions/${rx.id}/dispense`, tok.pharm, {
          lines: [{ prescriptionItemId: rx.items[0].id, inventoryItemId: m, quantity: 1 }],
        }).expect(409);
        await call('post', '/api/v1/pharmacy/stock/receipts', tok.pharm, { facilityId: f1, inventoryItemId: m, batchNumber: 'MID2', expiryDate: '2030-05-25', quantity: 1 }).expect(400);
      } finally {
        ctx.clock.current = realNow;
      }
    });

    it('scopes dispensing to the prescription\'s facility', async () => {
      const { rx } = await prescription([item(1, med)]);
      await call('get', `/api/v1/prescriptions/${rx.id}`, tok.annexPharm).expect(404);
      await call('post', `/api/v1/prescriptions/${rx.id}/dispense`, tok.annexPharm, {
        lines: [{ prescriptionItemId: rx.items[0].id, inventoryItemId: med, quantity: 1 }],
      }).expect(404);
      await call('post', `/api/v1/prescriptions/${rx.id}/dispense`, tok.rec, { lines: [] }).expect(403);
    });

    it('keeps stock consistent when two pharmacists race for the last units', async () => {
      const scarce = (await call('post', '/api/v1/pharmacy/medicines', tok.pharm, { name: 'Scarcin', strength: '10 mg', form: 'Tablet' })).body.id;
      const batch = (await call('post', '/api/v1/pharmacy/stock/receipts', tok.pharm, { facilityId: f1, inventoryItemId: scarce, batchNumber: 'SCARCE', expiryDate: '2030-12-31', quantity: 10 })).body.id;
      const a = await prescription([{ ...item(10, scarce), medicineName: 'Scarcin 10 mg' }]);
      const b = await prescription([{ ...item(10, scarce), medicineName: 'Scarcin 10 mg' }]);

      const results = await Promise.all([
        call('post', `/api/v1/prescriptions/${a.rx.id}/dispense`, tok.pharm, { lines: [{ prescriptionItemId: a.rx.items[0].id, inventoryItemId: scarce, quantity: 10 }] }),
        call('post', `/api/v1/prescriptions/${b.rx.id}/dispense`, tok.pharm2, { lines: [{ prescriptionItemId: b.rx.items[0].id, inventoryItemId: scarce, quantity: 10 }] }),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
      expect(await stockOf(batch)).toBe(0);

      const moves = await ctx.prisma.stockMovement.aggregate({ where: { batchId: batch }, _sum: { quantityDelta: true } });
      expect(moves._sum.quantityDelta).toBe(0); // +10 received, -10 dispensed
    });

    it('dispenses once when the same request is retried with its Idempotency-Key', async () => {
      const m = (await call('post', '/api/v1/pharmacy/medicines', tok.pharm, { name: 'Retrycillin', strength: '250 mg', form: 'Capsule' })).body.id;
      const batch = (await call('post', '/api/v1/pharmacy/stock/receipts', tok.pharm, { facilityId: f1, inventoryItemId: m, batchNumber: 'RETRY', expiryDate: '2030-12-31', quantity: 20 })).body.id;
      const { rx } = await prescription([{ ...item(6, m), medicineName: 'Retrycillin 250 mg' }]);
      const lines = [{ prescriptionItemId: rx.items[0].id, inventoryItemId: m, quantity: 2 }];
      const send = (key: string, body = lines, rxId = rx.id) =>
        call('post', `/api/v1/prescriptions/${rxId}/dispense`, tok.pharm, { lines: body }, { 'Idempotency-Key': key });

      // The network failed after the server dispensed; the app sends the same request again.
      const first = await send('dispense-key-0001').expect(201);
      const retry = await send('dispense-key-0001').expect(201);
      expect(retry.body.id).toBe(first.body.id);
      // Two retries racing each other.
      const raced = await Promise.all([send('dispense-key-0002'), send('dispense-key-0002')]);
      expect(raced.map((r) => r.status)).toEqual([201, 201]);
      expect(raced[0].body.id).toBe(raced[1].body.id);

      // Two dispenses happened (2 + 2), not four.
      expect((await ctx.prisma.stockBatch.findUniqueOrThrow({ where: { id: batch } })).quantityOnHand).toBe(16);
      const after = (await call('get', `/api/v1/prescriptions/${rx.id}`, tok.pharm).expect(200)).body;
      expect(after.items[0].remainingQuantity).toBe(2);
      expect(await ctx.prisma.dispensingRecord.count({ where: { prescriptionId: rx.id } })).toBe(2);

      // The same key for a different request is refused, not silently answered with the old result.
      await send('dispense-key-0001', [{ ...lines[0], quantity: 1 }]).expect(409);
      await send('bad key!').expect(400);
      // Without a key, dispensing works as before.
      await call('post', `/api/v1/prescriptions/${rx.id}/dispense`, tok.pharm, { lines }).expect(201);
    });

    it('refuses negative stock even if application code is bypassed', async () => {
      await expect(ctx.prisma.stockBatch.update({ where: { id: b1 }, data: { quantityOnHand: -1 } })).rejects.toThrow();
    });
  });

  describe('invoices and payments', () => {
    let patientId: string;
    beforeAll(async () => {
      patientId = await newPatient();
    });

    const invoiceBody = (items: object[] = [{ description: 'Consultation', quantity: 1, unitPrice: 50000 }, { description: 'Dressing', quantity: 2, unitPrice: 12500 }]) => ({
      facilityId: f1, patientId, items,
    });

    it('computes totals server-side and rejects client-supplied money fields', async () => {
      const r = await call('post', '/api/v1/invoices', tok.bill1, invoiceBody());
      expect(r.status).toBe(201);
      expect(r.body.total).toBe(75000);
      expect(r.body.status).toBe('DRAFT');
      expect(r.body.number).toBeNull();
      await call('post', '/api/v1/invoices', tok.bill1, { ...invoiceBody(), total: 1 }).expect(400);
      await call('post', '/api/v1/invoices', tok.bill1, invoiceBody([{ description: 'Bad', quantity: 1, unitPrice: -5 }])).expect(400);
      await call('post', '/api/v1/invoices', tok.bill1, invoiceBody([{ description: 'Frac', quantity: 1, unitPrice: 10.5 }])).expect(400);
      await call('post', '/api/v1/invoices', tok.doc, invoiceBody()).expect(403);
      await call('post', '/api/v1/invoices', tok.rec, invoiceBody()).expect(403);
    });

    it('edits drafts with version checks, then freezes the invoice on issue', async () => {
      const inv = (await call('post', '/api/v1/invoices', tok.bill1, invoiceBody())).body;
      await call('patch', `/api/v1/invoices/${inv.id}`, tok.bill1, { version: inv.version + 5, items: [{ description: 'Xray', quantity: 1, unitPrice: 100 }] }).expect(409);
      const edited = await call('patch', `/api/v1/invoices/${inv.id}`, tok.bill1, { version: inv.version, items: [{ description: 'Consultation', quantity: 1, unitPrice: 60000 }] });
      expect(edited.status).toBe(200);
      expect(edited.body.total).toBe(60000);

      const issued = await call('post', `/api/v1/invoices/${inv.id}/issue`, tok.bill1, {});
      expect(issued.status).toBe(200);
      expect(issued.body.status).toBe('ISSUED');
      expect(issued.body.number).toMatch(/^INV-\d{6}$/);

      await call('patch', `/api/v1/invoices/${inv.id}`, tok.bill1, { version: issued.body.version, items: [{ description: 'Sneaky', quantity: 1, unitPrice: 1 }] }).expect(409);
      await call('post', `/api/v1/invoices/${inv.id}/issue`, tok.bill1, {}).expect(409);

      const second = (await call('post', '/api/v1/invoices', tok.bill1, invoiceBody())).body;
      const issued2 = await call('post', `/api/v1/invoices/${second.id}/issue`, tok.bill1, {});
      expect(Number(issued2.body.number.slice(4))).toBe(Number(issued.body.number.slice(4)) + 1);
    });

    it('takes partial and full payments, issues receipts, and refuses overpayment', async () => {
      const inv = (await call('post', '/api/v1/invoices', tok.bill1, invoiceBody([{ description: 'Procedure', quantity: 1, unitPrice: 100000 }]))).body;
      await call('post', `/api/v1/invoices/${inv.id}/payments`, tok.bill1, { amount: 1000, method: 'CASH' }).expect(409); // still a draft
      await call('post', `/api/v1/invoices/${inv.id}/issue`, tok.bill1, {}).expect(200);

      await call('post', `/api/v1/invoices/${inv.id}/payments`, tok.bill1, { amount: 100001, method: 'CASH' }).expect(409);
      await call('post', `/api/v1/invoices/${inv.id}/payments`, tok.bill1, { amount: 0, method: 'CASH' }).expect(400);
      await call('post', `/api/v1/invoices/${inv.id}/payments`, tok.bill1, { amount: 10, method: 'BITCOIN' }).expect(400);
      await call('post', `/api/v1/invoices/${inv.id}/payments`, tok.rec, { amount: 10, method: 'CASH' }).expect(403);

      const p1 = await call('post', `/api/v1/invoices/${inv.id}/payments`, tok.bill1, { amount: 40000, method: 'UPI', reference: 'UPI-REF-1' });
      expect(p1.status).toBe(201);
      expect(p1.body.receiptNumber).toMatch(/^RCP-\d{6}$/);
      expect((await call('get', `/api/v1/invoices/${inv.id}`, tok.bill1)).body.status).toBe('PARTIALLY_PAID');

      await call('post', `/api/v1/invoices/${inv.id}/payments`, tok.bill1, { amount: 60000, method: 'CARD' }).expect(201);
      const paid = (await call('get', `/api/v1/invoices/${inv.id}`, tok.bill1)).body;
      expect(paid.status).toBe('PAID');
      expect(paid.balance).toBe(0);
      await call('post', `/api/v1/invoices/${inv.id}/payments`, tok.bill1, { amount: 1, method: 'CASH' }).expect(409);

      const receipt = await call('get', `/api/v1/payments/${p1.body.id}/receipt`, tok.bill2).expect(200);
      expect(receipt.body.receiptNumber).toBe(p1.body.receiptNumber);
      expect(receipt.body.amount).toBe(40000);
      expect(receipt.body.invoice.number).toBe(paid.number);
      expect(receipt.body.currency).toBe('INR');
    });

    it('never charges twice for a retried payment', async () => {
      const inv = (await call('post', '/api/v1/invoices', tok.bill1, invoiceBody([{ description: 'Test', quantity: 1, unitPrice: 20000 }]))).body;
      await call('post', `/api/v1/invoices/${inv.id}/issue`, tok.bill1, {}).expect(200);
      const headers = { 'idempotency-key': 'pay-retry-key-0001' };
      const a = await call('post', `/api/v1/invoices/${inv.id}/payments`, tok.bill1, { amount: 5000, method: 'CASH' }, headers);
      const b = await call('post', `/api/v1/invoices/${inv.id}/payments`, tok.bill1, { amount: 5000, method: 'CASH' }, headers);
      expect(a.status).toBe(201);
      expect(b.body.id).toBe(a.body.id);
      expect((await call('get', `/api/v1/invoices/${inv.id}`, tok.bill1)).body.amountPaid).toBe(5000);
      await call('post', `/api/v1/invoices/${inv.id}/payments`, tok.bill1, { amount: 9000, method: 'CASH' }, headers).expect(409);
    });

    it('holds the line under concurrent payments', async () => {
      const inv = (await call('post', '/api/v1/invoices', tok.bill1, invoiceBody([{ description: 'Race', quantity: 1, unitPrice: 10000 }]))).body;
      await call('post', `/api/v1/invoices/${inv.id}/issue`, tok.bill1, {}).expect(200);
      const results = await Promise.all(
        Array.from({ length: 4 }, (_, i) => call('post', `/api/v1/invoices/${inv.id}/payments`, i % 2 ? tok.bill1 : tok.bill2, { amount: 4000, method: 'CASH' })),
      );
      expect(results.filter((r) => r.status === 201)).toHaveLength(2);
      expect(results.filter((r) => r.status === 409)).toHaveLength(2);
      const final = (await call('get', `/api/v1/invoices/${inv.id}`, tok.bill1)).body;
      expect(final.amountPaid).toBe(8000);
      expect(final.payments).toHaveLength(2);
    });

    it('cancels only unpaid invoices', async () => {
      const unpaid = (await call('post', '/api/v1/invoices', tok.bill1, invoiceBody())).body;
      await call('post', `/api/v1/invoices/${unpaid.id}/issue`, tok.bill1, {}).expect(200);
      await call('post', `/api/v1/invoices/${unpaid.id}/cancel`, tok.bill1, { reason: 'abc' }).expect(400);
      await call('post', `/api/v1/invoices/${unpaid.id}/cancel`, tok.bill1, { reason: 'Raised in error' }).expect(200);
      await call('post', `/api/v1/invoices/${unpaid.id}/payments`, tok.bill1, { amount: 100, method: 'CASH' }).expect(409);

      const partly = (await call('post', '/api/v1/invoices', tok.bill1, invoiceBody())).body;
      await call('post', `/api/v1/invoices/${partly.id}/issue`, tok.bill1, {}).expect(200);
      await call('post', `/api/v1/invoices/${partly.id}/payments`, tok.bill1, { amount: 100, method: 'CASH' }).expect(201);
      await call('post', `/api/v1/invoices/${partly.id}/cancel`, tok.bill1, { reason: 'Customer left' }).expect(409);
    });

    it('rejects impossible totals at the database level', async () => {
      const inv = (await call('post', '/api/v1/invoices', tok.bill1, invoiceBody())).body;
      await expect(ctx.prisma.invoice.update({ where: { id: inv.id }, data: { amountPaid: inv.total + 1 } })).rejects.toThrow();
    });
  });

  describe('refunds', () => {
    let invoiceId: string;
    let paymentId: string;

    beforeAll(async () => {
      const patientId = await newPatient();
      const inv = (await call('post', '/api/v1/invoices', tok.bill1, {
        facilityId: f1, patientId, items: [{ description: 'Surgery', quantity: 1, unitPrice: 200000 }],
      })).body;
      invoiceId = inv.id;
      await call('post', `/api/v1/invoices/${inv.id}/issue`, tok.bill1, {}).expect(200);
      paymentId = (await call('post', `/api/v1/invoices/${inv.id}/payments`, tok.bill1, { amount: 150000, method: 'CARD' })).body.id;
    });

    it('requires a different approver and caps refunds at what was paid', async () => {
      await call('post', `/api/v1/payments/${paymentId}/refunds`, tok.bill1, { amount: 150001, reason: 'Too much refund' }).expect(409);
      await call('post', `/api/v1/payments/${paymentId}/refunds`, tok.bill1, { amount: 100, reason: 'abc' }).expect(400);
      await call('post', `/api/v1/payments/${paymentId}/refunds`, tok.rec, { amount: 100, reason: 'Not billing staff' }).expect(403);

      const r = await call('post', `/api/v1/payments/${paymentId}/refunds`, tok.bill1, { amount: 100000, reason: 'Procedure was cancelled' });
      expect(r.status).toBe(201);
      expect(r.body.status).toBe('REQUESTED');

      await call('post', `/api/v1/refunds/${r.body.id}/approve`, tok.bill1, {}).expect(403); // self-approval
      // Pending refunds count against the available amount.
      await call('post', `/api/v1/payments/${paymentId}/refunds`, tok.bill2, { amount: 60000, reason: 'Second request' }).expect(409);

      const ok = await call('post', `/api/v1/refunds/${r.body.id}/approve`, tok.bill2, { note: 'Verified with surgeon' });
      expect(ok.status).toBe(200);
      expect(ok.body.status).toBe('APPROVED');
      await call('post', `/api/v1/refunds/${r.body.id}/approve`, tok.bill2, {}).expect(409);
      await call('post', `/api/v1/refunds/${r.body.id}/reject`, tok.bill2, {}).expect(409);

      const inv = (await call('get', `/api/v1/invoices/${invoiceId}`, tok.bill1)).body;
      expect(inv.amountRefunded).toBe(100000);
      expect(inv.netPaid).toBe(50000);
    });

    it('lets rejection free the amount and lets a hospital admin approve', async () => {
      const r = (await call('post', `/api/v1/payments/${paymentId}/refunds`, tok.bill1, { amount: 50000, reason: 'Partial goodwill refund' })).body;
      await call('post', `/api/v1/refunds/${r.id}/reject`, tok.bill2, { note: 'Not justified' }).expect(200);

      const again = await call('post', `/api/v1/payments/${paymentId}/refunds`, tok.bill1, { amount: 50000, reason: 'Request after review' });
      expect(again.status).toBe(201);
      await call('post', `/api/v1/refunds/${again.body.id}/approve`, admin, {}).expect(200);
      expect((await call('get', `/api/v1/invoices/${invoiceId}`, tok.bill1)).body.amountRefunded).toBe(150000);
      await call('post', `/api/v1/payments/${paymentId}/refunds`, tok.bill1, { amount: 1, reason: 'Nothing left to give' }).expect(409);
    });

    it('lists refunds for follow-up', async () => {
      const pending = await call('get', '/api/v1/refunds?status=REQUESTED', tok.bill2).expect(200);
      expect(pending.body.items.every((r: { status: string }) => r.status === 'REQUESTED')).toBe(true);
    });

    it('lists only refunds of the facilities the user works at', async () => {
      await staff('annexBill', 'BILLING_STAFF', [f2]);
      const patientId = await newPatient();
      const inv = (await call('post', '/api/v1/invoices', tok.annexBill, {
        facilityId: f2, patientId, items: [{ description: 'Annex scan', quantity: 1, unitPrice: 5000 }],
      })).body;
      await call('post', `/api/v1/invoices/${inv.id}/issue`, tok.annexBill, {}).expect(200);
      const pay = (await call('post', `/api/v1/invoices/${inv.id}/payments`, tok.annexBill, { amount: 5000, method: 'CASH' })).body;
      const annexRefund = (await call('post', `/api/v1/payments/${pay.id}/refunds`, tok.annexBill, { amount: 1000, reason: 'Annex overcharge' })).body;

      const ids = async (token: string, query = '') =>
        ((await call('get', `/api/v1/refunds${query}`, token).expect(200)).body.items as { id: string; invoiceId: string }[]);
      const mainList = await ids(tok.bill2);
      expect(mainList.length).toBeGreaterThan(0);
      expect(mainList.map((r) => r.id)).not.toContain(annexRefund.id);
      expect(mainList.every((r) => r.invoiceId !== inv.id)).toBe(true);
      const annexList = await ids(tok.annexBill);
      expect(annexList.map((r) => r.id)).toEqual([annexRefund.id]);
      // Asking for another facility is refused; asking for one's own narrows the list.
      await call('get', `/api/v1/refunds?facilityId=${f2}`, tok.bill2).expect(403);
      expect((await ids(tok.annexBill, `?facilityId=${f2}`)).map((r) => r.id)).toEqual([annexRefund.id]);
      // Totals follow the same rule.
      const total = (await call('get', '/api/v1/refunds', tok.annexBill).expect(200)).body.total;
      expect(total).toBe(1);
    });
  });

  describe('invoice amount limits', () => {
    const CRORE = 1_00_00_000_00; // INR 1,00,00,000 in paise
    const create = async (items: { description: string; quantity: number; unitPrice: number }[]) =>
      call('post', '/api/v1/invoices', tok.bill1, { facilityId: f1, patientId: await newPatient(), items });

    it('refuses a line or invoice larger than the limit with a clear message, never a server error', async () => {
      // 1,000 units at INR 1 lakh each = INR 10 crore: above what the money columns hold.
      const tooBigLine = await create([{ description: 'Implant', quantity: 1000, unitPrice: 100_000_00 }]);
      expect(tooBigLine.status).toBe(400);
      expect(tooBigLine.body.message).toMatch(/1,00,00,000/);
      // Each line fine, the sum too big.
      const tooBigTotal = await create([
        { description: 'Part A', quantity: 600, unitPrice: 100_000_00 },
        { description: 'Part B', quantity: 600, unitPrice: 100_000_00 },
      ]);
      expect(tooBigTotal.status).toBe(400);
      expect(await ctx.prisma.invoice.count({ where: { total: { gt: CRORE } } })).toBe(0);
    });

    it('accepts an invoice of exactly the limit, and keeps the limit when items are replaced', async () => {
      const ok = await create([{ description: 'Package', quantity: 1000, unitPrice: 10_000_00 }]);
      expect(ok.status).toBe(201);
      expect(ok.body.total).toBe(CRORE);
      const edit = await call('patch', `/api/v1/invoices/${ok.body.id}`, tok.bill1, {
        version: ok.body.version, items: [{ description: 'Package', quantity: 1000, unitPrice: 100_000_00 }],
      });
      expect(edit.status).toBe(400);
      expect((await ctx.prisma.invoice.findUniqueOrThrow({ where: { id: ok.body.id } })).total).toBe(CRORE);
    });
  });
});
