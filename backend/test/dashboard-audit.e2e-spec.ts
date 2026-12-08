import { STRONG_PW, SUPER, TestCtx, bearer, bootstrap, tokensFor } from './helpers';

describe('Dashboard summary and audit log (e2e)', () => {
  let ctx: TestCtx;
  let superToken: string;
  const tenants: Record<string, { id: string; adminEmail: string }> = {};

  beforeAll(async () => {
    ctx = await bootstrap();
    superToken = (await tokensFor(ctx, SUPER.email, SUPER.password)).accessToken;
    for (const code of ['alpha-hospital', 'beta-hospital']) {
      const adminEmail = `admin@${code}.test`;
      const res = await ctx.http().post('/api/v1/tenants').set(bearer(superToken))
        .send({ name: code, code, admin: { email: adminEmail, fullName: 'Admin', password: STRONG_PW } })
        .expect(201);
      tenants[code] = { id: res.body.id, adminEmail };
    }
  });

  afterAll(async () => {
    await ctx.app.close();
  });

  const adminToken = async (code: string) => (await tokensFor(ctx, tenants[code].adminEmail, STRONG_PW, code)).accessToken;

  describe('GET /dashboard/summary', () => {
    it('gives platform admins a network-wide view', async () => {
      const res = await ctx.http().get('/api/v1/dashboard/summary').set(bearer(superToken)).expect(200);
      expect(res.body.scope).toBe('platform');
      expect(res.body.totals.hospitals).toBe(2);
      expect(res.body.recentHospitals).toHaveLength(2);
      expect(res.body.registrationTrend).toHaveLength(30);
    });

    it('pins a hospital admin to their own tenant', async () => {
      const token = await adminToken('alpha-hospital');
      const res = await ctx.http().get('/api/v1/dashboard/summary').set(bearer(token)).expect(200);
      expect(res.body.scope).toBe('tenant');
      expect(res.body.totals.hospitals).toBe(1);
      expect(res.body.recentHospitals).toEqual([]);
    });

    it("rejects a hospital admin asking for another tenant's summary", async () => {
      const token = await adminToken('alpha-hospital');
      await ctx.http().get(`/api/v1/dashboard/summary?tenantId=${tenants['beta-hospital'].id}`).set(bearer(token)).expect(404);
    });

    it('refuses staff without a reporting permission, and anonymous callers', async () => {
      const token = await adminToken('alpha-hospital');
      await ctx.http().post('/api/v1/users').set(bearer(token))
        .send({ email: 'nurse@alpha-hospital.test', fullName: 'Nurse', password: STRONG_PW, role: 'NURSE' }).expect(201);
      const nurse = (await tokensFor(ctx, 'nurse@alpha-hospital.test', STRONG_PW, 'alpha-hospital')).accessToken;
      await ctx.http().get('/api/v1/dashboard/summary').set(bearer(nurse)).expect(403);
      await ctx.http().get('/api/v1/dashboard/summary').expect(401);
    });

    it('validates the days window', async () => {
      await ctx.http().get('/api/v1/dashboard/summary?days=1').set(bearer(superToken)).expect(400);
    });
  });

  describe('GET /audit-logs', () => {
    it('only returns the caller tenant, even when another tenantId is sent', async () => {
      const token = await adminToken('beta-hospital');
      const own = await ctx.prisma.auditLog.count({ where: { tenantId: tenants['beta-hospital'].id } });
      const res = await ctx.http()
        .get(`/api/v1/audit-logs?pageSize=100&tenantId=${tenants['alpha-hospital'].id}`)
        .set(bearer(token))
        .expect(200);
      expect(res.body.total).toBe(own);
    });

    it('does not expose metadata, IP addresses or tokens', async () => {
      const token = await adminToken('alpha-hospital');
      const res = await ctx.http().get('/api/v1/audit-logs').set(bearer(token)).expect(200);
      expect(res.body.items.length).toBeGreaterThan(0);
      for (const row of res.body.items) {
        expect(row).not.toHaveProperty('metadata');
        expect(row).not.toHaveProperty('ip');
      }
      expect(JSON.stringify(res.body)).not.toContain(STRONG_PW);
    });

    it('filters by action prefix', async () => {
      const token = await adminToken('alpha-hospital');
      const res = await ctx.http().get('/api/v1/audit-logs?action=auth.login').set(bearer(token)).expect(200);
      expect(res.body.items.length).toBeGreaterThan(0);
      expect(res.body.items.every((r: { action: string }) => r.action.startsWith('auth.login'))).toBe(true);
    });

    it('is forbidden without audit:read', async () => {
      const nurse = (await tokensFor(ctx, 'nurse@alpha-hospital.test', STRONG_PW, 'alpha-hospital')).accessToken;
      await ctx.http().get('/api/v1/audit-logs').set(bearer(nurse)).expect(403);
    });
  });
});

describe('List filters used by the admin portal (e2e)', () => {
  let ctx: TestCtx;
  let superToken: string;

  beforeAll(async () => {
    ctx = await bootstrap();
    superToken = (await tokensFor(ctx, SUPER.email, SUPER.password)).accessToken;
    for (const [code, name] of [['sunrise-clinic', 'Sunrise Clinic'], ['metro-care', 'MetroCare Hospital']]) {
      await ctx.http().post('/api/v1/tenants').set(bearer(superToken))
        .send({ name, code, admin: { email: `admin@${code}.test`, fullName: 'Admin', password: STRONG_PW } }).expect(201);
    }
  });

  afterAll(async () => {
    await ctx.app.close();
  });

  it('filters hospitals by name/code and status', async () => {
    const byName = await ctx.http().get('/api/v1/tenants?q=sunrise').set(bearer(superToken)).expect(200);
    expect(byName.body.items.map((t: { code: string }) => t.code)).toEqual(['sunrise-clinic']);
    const id = byName.body.items[0].id;
    await ctx.http().patch(`/api/v1/tenants/${id}/status`).set(bearer(superToken)).send({ status: 'SUSPENDED' }).expect(200);
    const suspended = await ctx.http().get('/api/v1/tenants?status=SUSPENDED').set(bearer(superToken)).expect(200);
    expect(suspended.body.total).toBe(1);
    await ctx.http().get('/api/v1/tenants?status=BOGUS').set(bearer(superToken)).expect(400);
  });

  it('filters staff by search text, role and active flag within one tenant', async () => {
    const tenants = await ctx.http().get('/api/v1/tenants?q=metro').set(bearer(superToken)).expect(200);
    const tenantId = tenants.body.items[0].id;
    const admin = (await tokensFor(ctx, 'admin@metro-care.test', STRONG_PW, 'metro-care')).accessToken;
    await ctx.http().post('/api/v1/users').set(bearer(admin))
      .send({ email: 'asha.nurse@metro-care.test', fullName: 'Asha Rao', password: STRONG_PW, role: 'NURSE' }).expect(201);
    await ctx.http().post('/api/v1/users').set(bearer(admin))
      .send({ email: 'ravi.lab@metro-care.test', fullName: 'Ravi Kumar', password: STRONG_PW, role: 'LAB_STAFF' }).expect(201);

    const q = await ctx.http().get(`/api/v1/users?tenantId=${tenantId}&q=asha`).set(bearer(superToken)).expect(200);
    expect(q.body.items.map((u: { email: string }) => u.email)).toEqual(['asha.nurse@metro-care.test']);
    const role = await ctx.http().get('/api/v1/users?role=LAB_STAFF').set(bearer(admin)).expect(200);
    expect(role.body.items.map((u: { email: string }) => u.email)).toEqual(['ravi.lab@metro-care.test']);
    const active = await ctx.http().get('/api/v1/users?isActive=false').set(bearer(admin)).expect(200);
    expect(active.body.total).toBe(0);
    await ctx.http().get('/api/v1/users?role=GOD').set(bearer(admin)).expect(400);
  });
});

describe('Hospital profile (e2e)', () => {
  let ctx: TestCtx;
  let superToken: string;
  const admin = (code: string) => ({ email: `admin@${code}.test`, fullName: 'Admin', password: STRONG_PW });

  beforeAll(async () => {
    ctx = await bootstrap();
    superToken = (await tokensFor(ctx, SUPER.email, SUPER.password)).accessToken;
  });

  afterAll(async () => {
    await ctx.app.close();
  });

  it('stores the profile supplied at creation and returns it', async () => {
    const res = await ctx.http().post('/api/v1/tenants').set(bearer(superToken))
      .send({
        name: 'City Care', code: 'city-care', admin: admin('city-care'),
        type: 'HOSPITAL', registrationNumber: ' REG-1001 ', email: 'info@citycare.test',
        phone: '+919800000001', city: 'Noida', state: 'Uttar Pradesh', pincode: '201301', address: 'Sector 62',
      })
      .expect(201);
    expect(res.body).toMatchObject({ type: 'HOSPITAL', registrationNumber: 'REG-1001', city: 'Noida', pincode: '201301' });
  });

  it('keeps old hospitals valid: every profile field is optional', async () => {
    const res = await ctx.http().post('/api/v1/tenants').set(bearer(superToken))
      .send({ name: 'Bare Clinic', code: 'bare-clinic', admin: admin('bare-clinic') }).expect(201);
    expect(res.body.type).toBeNull();
    expect(res.body.registrationNumber).toBeNull();
  });

  it('rejects a duplicate registration number with a clear conflict', async () => {
    const res = await ctx.http().post('/api/v1/tenants').set(bearer(superToken))
      .send({ name: 'Other', code: 'other-hosp', admin: admin('other-hosp'), registrationNumber: 'REG-1001' })
      .expect(409);
    expect(res.body.message).toMatch(/registration number/i);
  });

  it('validates profile fields', async () => {
    const base = { name: 'Bad', code: 'bad-hosp', admin: admin('bad-hosp') };
    for (const patch of [{ type: 'ZOO' }, { pincode: '12' }, { phone: 'call-me' }, { email: 'nope' }]) {
      await ctx.http().post('/api/v1/tenants').set(bearer(superToken)).send({ ...base, ...patch }).expect(400);
    }
  });

  it('updates the profile, clears a value with a blank string and audits the change', async () => {
    const list = await ctx.http().get('/api/v1/tenants?q=city-care').set(bearer(superToken)).expect(200);
    const id = list.body.items[0].id;
    const res = await ctx.http().patch(`/api/v1/tenants/${id}`).set(bearer(superToken))
      .send({ name: 'City Care Hospital', city: 'Delhi', address: '' }).expect(200);
    expect(res.body).toMatchObject({ name: 'City Care Hospital', city: 'Delhi', address: null, state: 'Uttar Pradesh' });
    const audit = await ctx.prisma.auditLog.findFirst({ where: { action: 'tenant.update', resourceId: id } });
    expect(audit).not.toBeNull();
  });

  it('only platform admins with tenant:manage may edit a hospital profile', async () => {
    const list = await ctx.http().get('/api/v1/tenants?q=bare').set(bearer(superToken)).expect(200);
    const id = list.body.items[0].id;
    const hospitalAdmin = (await tokensFor(ctx, 'admin@bare-clinic.test', STRONG_PW, 'bare-clinic')).accessToken;
    await ctx.http().patch(`/api/v1/tenants/${id}`).set(bearer(hospitalAdmin)).send({ city: 'Pune' }).expect(403);
    await ctx.http().patch(`/api/v1/tenants/${id}`).send({ city: 'Pune' }).expect(401);
  });

  it('reports hospital distribution by type on the dashboard', async () => {
    const res = await ctx.http().get('/api/v1/dashboard/summary').set(bearer(superToken)).expect(200);
    const byType = Object.fromEntries(res.body.hospitalTypes.map((t: { type: string | null; count: number }) => [String(t.type), t.count]));
    expect(byType).toMatchObject({ HOSPITAL: 1, null: 1 });
    const city = res.body.recentHospitals.find((h: { code: string }) => h.code === 'city-care');
    expect(city).toMatchObject({ city: 'Delhi', type: 'HOSPITAL' });
  });
});

describe('ABDM status (e2e)', () => {
  let ctx: TestCtx;

  beforeAll(async () => {
    ctx = await bootstrap();
  });

  afterAll(async () => {
    await ctx.app.close();
  });

  it('reports mock mode without claiming a connection, and never returns credentials', async () => {
    const superToken = (await tokensFor(ctx, SUPER.email, SUPER.password)).accessToken;
    const res = await ctx.http().get('/api/v1/abdm/status').set(bearer(superToken)).expect(200);
    expect(res.body).toMatchObject({ mode: 'mock', connected: false, certified: false, adapterImplemented: false });
    expect(JSON.stringify(res.body)).not.toMatch(/secret|client_?id":"/i);
  });

  it('is refused for staff without abdm:status:read, and for anonymous callers', async () => {
    const superToken = (await tokensFor(ctx, SUPER.email, SUPER.password)).accessToken;
    await ctx.http().post('/api/v1/tenants').set(bearer(superToken))
      .send({ name: 'Abdm Hosp', code: 'abdm-hosp', admin: { email: 'admin@abdm-hosp.test', fullName: 'Admin', password: STRONG_PW } })
      .expect(201);
    const admin = (await tokensFor(ctx, 'admin@abdm-hosp.test', STRONG_PW, 'abdm-hosp')).accessToken;
    await ctx.http().post('/api/v1/users').set(bearer(admin))
      .send({ email: 'lab@abdm-hosp.test', fullName: 'Lab', password: STRONG_PW, role: 'LAB_STAFF' }).expect(201);
    const lab = (await tokensFor(ctx, 'lab@abdm-hosp.test', STRONG_PW, 'abdm-hosp')).accessToken;
    await ctx.http().get('/api/v1/abdm/status').set(bearer(lab)).expect(403);
    await ctx.http().get('/api/v1/abdm/status').expect(401);
    await ctx.http().get('/api/v1/abdm/status').set(bearer(admin)).expect(200);
  });
});

describe('Dashboard feed details (e2e)', () => {
  let ctx: TestCtx;

  beforeAll(async () => {
    ctx = await bootstrap();
  });

  afterAll(async () => {
    await ctx.app.close();
  });

  it('shows per-hospital patient counts and keeps sign-ins and read-access out of recent activity', async () => {
    const superToken = (await tokensFor(ctx, SUPER.email, SUPER.password)).accessToken;
    await ctx.http().post('/api/v1/tenants').set(bearer(superToken))
      .send({ name: 'Feed Hosp', code: 'feed-hosp', admin: { email: 'admin@feed-hosp.test', fullName: 'Admin', password: STRONG_PW } })
      .expect(201);
    const admin = (await tokensFor(ctx, 'admin@feed-hosp.test', STRONG_PW, 'feed-hosp')).accessToken;
    await ctx.http().get('/api/v1/patients').set(bearer(admin));

    const res = await ctx.http().get('/api/v1/dashboard/summary').set(bearer(superToken)).expect(200);
    const hosp = res.body.recentHospitals.find((h: { code: string }) => h.code === 'feed-hosp');
    expect(hosp).toMatchObject({ patients: 0 });
    const actions: string[] = res.body.recentActivity.map((a: { action: string }) => a.action);
    expect(actions).toContain('tenant.create');
    expect(actions.some((a) => a.startsWith('auth.') || a.endsWith('.read'))).toBe(false);
  });
});
