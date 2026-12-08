import { STRONG_PW, SUPER, TestCtx, bearer, bootstrap, tokensFor } from './helpers';

describe('Reports summary (e2e)', () => {
  let ctx: TestCtx;
  let admin: string;
  let billing: string;
  let facilityId: string;
  let patientId: string;

  const call = (method: 'get' | 'post', path: string, token: string, body?: object) =>
    ctx.http()[method](path).set(bearer(token)).send(body);

  async function invoice(amount: number, then: 'draft' | 'issue' | 'cancel', paid = 0) {
    const inv = (await call('post', '/api/v1/invoices', billing, {
      facilityId, patientId, items: [{ description: 'Service', quantity: 1, unitPrice: amount }],
    })).body;
    if (then === 'draft') return inv.id;
    expect((await call('post', `/api/v1/invoices/${inv.id}/issue`, billing, {})).status).toBe(200);
    if (paid) expect((await call('post', `/api/v1/invoices/${inv.id}/payments`, billing, { amount: paid, method: 'CASH' })).status).toBe(201);
    if (then === 'cancel') expect((await call('post', `/api/v1/invoices/${inv.id}/cancel`, billing, { reason: 'Raised in error' })).status).toBe(200);
    return inv.id;
  }

  beforeAll(async () => {
    ctx = await bootstrap();
    const superToken = (await tokensFor(ctx, SUPER.email, SUPER.password)).accessToken;
    expect((await call('post', '/api/v1/tenants', superToken, {
      name: 'Kappa', code: 'kappa-hospital', admin: { email: 'admin@kappa.test', fullName: 'Admin', password: STRONG_PW },
    })).status).toBe(201);
    admin = (await tokensFor(ctx, 'admin@kappa.test', STRONG_PW, 'kappa-hospital')).accessToken;
    facilityId = (await call('post', '/api/v1/facilities', admin, { name: 'Main', code: 'MAIN' })).body.id;
    for (const [email, role] of [['bill@kappa.test', 'BILLING_STAFF'], ['rec@kappa.test', 'RECEPTIONIST']]) {
      expect((await call('post', '/api/v1/users', admin, { email, fullName: role, password: STRONG_PW, role, facilityIds: [facilityId] })).status).toBe(201);
    }
    billing = (await tokensFor(ctx, 'bill@kappa.test', STRONG_PW, 'kappa-hospital')).accessToken;
    const rec = (await tokensFor(ctx, 'rec@kappa.test', STRONG_PW, 'kappa-hospital')).accessToken;
    patientId = (await call('post', '/api/v1/patients', rec, {
      fullName: 'Report Patient', dateOfBirth: '1980-01-01', gender: 'MALE', phone: '+919811100000', facilityId,
    })).body.id;

    await invoice(1000_00, 'issue'); // unpaid
    await invoice(2000_00, 'issue', 500_00); // part paid
    await invoice(5000_00, 'cancel'); // cancelled: owes nothing
    await invoice(700_00, 'draft'); // not issued: not reported
  });

  afterAll(async () => {
    await ctx.app.close();
  });

  it('leaves cancelled invoices out of invoiced and outstanding, and reports them separately', async () => {
    const res = await call('get', '/api/v1/reports/summary', admin);
    expect(res.status).toBe(200);
    const b = res.body.billing;
    expect(b.invoiced).toBe(3000_00);
    expect(b.outstanding).toBe(2500_00);
    expect(b.collected).toBe(500_00);
    expect(b.cancelled).toEqual({ count: 1, total: 5000_00 });
    // The per-status breakdown still shows every issued status, cancelled included; drafts are not reported.
    const byStatus = Object.fromEntries(b.invoices.map((r: { status: string; count: number }) => [r.status, r.count]));
    expect(byStatus).toEqual({ ISSUED: 1, PARTIALLY_PAID: 1, CANCELLED: 1 });
  });
});
