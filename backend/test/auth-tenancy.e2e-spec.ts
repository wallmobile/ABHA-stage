import { STRONG_PW, SUPER, TestCtx, bearer, bootstrap, login, tokensFor } from './helpers';

describe('Phase 2: authentication, authorization and tenant isolation (e2e)', () => {
  let ctx: TestCtx;
  let superToken: string;
  const tenants: Record<string, { id: string; code: string; adminEmail: string }> = {};

  beforeAll(async () => {
    ctx = await bootstrap();
    superToken = (await tokensFor(ctx, SUPER.email, SUPER.password)).accessToken;
    for (const code of ['alpha-hospital', 'beta-hospital']) {
      const adminEmail = `admin@${code}.test`;
      const res = await ctx.http().post('/api/v1/tenants').set(bearer(superToken))
        .send({ name: code, code, admin: { email: adminEmail, fullName: 'Admin', password: STRONG_PW } })
        .expect(201);
      tenants[code] = { id: res.body.id, code, adminEmail };
    }
  });

  afterAll(async () => {
    await ctx.app.close();
  });

  const adminToken = async (code: string) => (await tokensFor(ctx, tenants[code].adminEmail, STRONG_PW, code)).accessToken;

  describe('login', () => {
    it('returns the same generic error for a wrong password and an unknown user', async () => {
      const wrong = await login(ctx, tenants['alpha-hospital'].adminEmail, 'Wrong-Passw0rd!!', 'alpha-hospital');
      const unknown = await login(ctx, 'nobody@alpha-hospital.test', STRONG_PW, 'alpha-hospital');
      expect(wrong.status).toBe(401);
      expect(unknown.status).toBe(401);
      expect(wrong.body.message).toBe(unknown.body.message);
    });

    it('does not let a tenant user log in without (or with another) tenant code', async () => {
      expect((await login(ctx, tenants['alpha-hospital'].adminEmail, STRONG_PW)).status).toBe(401);
      expect((await login(ctx, tenants['alpha-hospital'].adminEmail, STRONG_PW, 'beta-hospital')).status).toBe(401);
    });

    it('locks the account after repeated failures, even for the correct password', async () => {
      const email = 'lockme@alpha-hospital.test';
      await ctx.http().post('/api/v1/users').set(bearer(await adminToken('alpha-hospital')))
        .send({ email, fullName: 'Lock Me', password: STRONG_PW, role: 'NURSE' }).expect(201);
      for (let i = 0; i < 5; i++) await login(ctx, email, 'Wrong-Passw0rd!!', 'alpha-hospital');
      expect((await login(ctx, email, STRONG_PW, 'alpha-hospital')).status).toBe(401);
    });

    it('locks the account even when wrong passwords arrive all at once', async () => {
      const email = 'burst@alpha-hospital.test';
      await ctx.http().post('/api/v1/users').set(bearer(await adminToken('alpha-hospital')))
        .send({ email, fullName: 'Burst Target', password: STRONG_PW, role: 'NURSE' }).expect(201);
      const user = await ctx.prisma.user.findFirstOrThrow({ where: { email } });

      // 20 guesses in parallel, as a script would send them.
      const results = await Promise.all(Array.from({ length: 20 }, (_, i) => login(ctx, email, `Wrong-Passw0rd-${i}`, 'alpha-hospital')));
      expect(results.every((r) => r.status === 401)).toBe(true);

      // At most 5 guesses were actually checked against the password; the rest were refused as locked.
      const checked = await ctx.prisma.auditLog.count({ where: { action: 'auth.login.failed', resourceId: user.id } });
      expect(checked).toBeLessThanOrEqual(5);
      expect((await ctx.prisma.user.findUniqueOrThrow({ where: { id: user.id } })).lockedUntil).not.toBeNull();
      // Locked: even the right password is refused.
      expect((await login(ctx, email, STRONG_PW, 'alpha-hospital')).status).toBe(401);
    });

    it('keeps a lock until its time and lifts it after, whatever the database time zone', async () => {
      const email = 'burst@alpha-hospital.test';
      const user = await ctx.prisma.user.findFirstOrThrow({ where: { email } });
      // One minute left: still locked (a time-zone slip of hours would wrongly treat it as expired).
      await ctx.prisma.user.update({ where: { id: user.id }, data: { lockedUntil: new Date(Date.now() + 60_000) } });
      expect((await login(ctx, email, STRONG_PW, 'alpha-hospital')).status).toBe(401);
      // A minute past: unlocked, and the right password works.
      await ctx.prisma.user.update({ where: { id: user.id }, data: { lockedUntil: new Date(Date.now() - 60_000) } });
      expect((await login(ctx, email, STRONG_PW, 'alpha-hospital')).status).toBe(200);
    });

    it('resets the count after a successful login', async () => {
      const email = 'reset@alpha-hospital.test';
      await ctx.http().post('/api/v1/users').set(bearer(await adminToken('alpha-hospital')))
        .send({ email, fullName: 'Reset Count', password: STRONG_PW, role: 'NURSE' }).expect(201);
      for (let i = 0; i < 4; i++) await login(ctx, email, 'Wrong-Passw0rd!!', 'alpha-hospital');
      expect((await login(ctx, email, STRONG_PW, 'alpha-hospital')).status).toBe(200);
      for (let i = 0; i < 4; i++) await login(ctx, email, 'Wrong-Passw0rd!!', 'alpha-hospital');
      expect((await login(ctx, email, STRONG_PW, 'alpha-hospital')).status).toBe(200);
    });

    it('writes an audit record without credentials', async () => {
      await tokensFor(ctx, tenants['beta-hospital'].adminEmail, STRONG_PW, 'beta-hospital');
      const logs = await ctx.prisma.auditLog.findMany({ where: { action: 'auth.login' } });
      expect(logs.length).toBeGreaterThan(0);
      expect(JSON.stringify(logs)).not.toContain(STRONG_PW);
    });
  });

  describe('sessions', () => {
    it('rejects unauthenticated and garbage tokens', async () => {
      await ctx.http().get('/api/v1/auth/me').expect(401);
      await ctx.http().get('/api/v1/auth/me').set(bearer('not.a.jwt')).expect(401);
    });

    it('returns the principal with roles and permissions', async () => {
      const res = await ctx.http().get('/api/v1/auth/me').set(bearer(await adminToken('alpha-hospital'))).expect(200);
      expect(res.body.roles).toEqual(['HOSPITAL_ADMIN']);
      expect(res.body.permissions).toContain('user:manage');
      expect(res.body.permissions).not.toContain('tenant:manage');
      expect(res.body.tenant.code).toBe('alpha-hospital');
      expect(res.body.passwordHash).toBeUndefined();
    });

    it('rotates refresh tokens and revokes the whole family on reuse', async () => {
      const first = await tokensFor(ctx, tenants['alpha-hospital'].adminEmail, STRONG_PW, 'alpha-hospital');
      const second = await ctx.http().post('/api/v1/auth/refresh').send({ refreshToken: first.refreshToken }).expect(200);
      await ctx.http().get('/api/v1/auth/me').set(bearer(second.body.accessToken)).expect(200);

      // Replaying the already-rotated token is treated as theft.
      await ctx.http().post('/api/v1/auth/refresh').send({ refreshToken: first.refreshToken }).expect(401);
      await ctx.http().get('/api/v1/auth/me').set(bearer(second.body.accessToken)).expect(401);
      await ctx.http().post('/api/v1/auth/refresh').send({ refreshToken: second.body.refreshToken }).expect(401);
    });

    it('logout invalidates the access token immediately', async () => {
      const t = await tokensFor(ctx, tenants['alpha-hospital'].adminEmail, STRONG_PW, 'alpha-hospital');
      await ctx.http().post('/api/v1/auth/logout').set(bearer(t.accessToken)).expect(204);
      await ctx.http().get('/api/v1/auth/me').set(bearer(t.accessToken)).expect(401);
      await ctx.http().post('/api/v1/auth/refresh').send({ refreshToken: t.refreshToken }).expect(401);
    });
  });

  describe('password reset', () => {
    it('is single-use, enforces strength, and revokes existing sessions', async () => {
      const email = tenants['beta-hospital'].adminEmail;
      const live = await tokensFor(ctx, email, STRONG_PW, 'beta-hospital');

      const res = await ctx.http().post('/api/v1/auth/forgot-password').send({ email, tenantCode: 'beta-hospital' }).expect(202);
      const unknown = await ctx.http().post('/api/v1/auth/forgot-password').send({ email: 'ghost@x.test', tenantCode: 'beta-hospital' }).expect(202);
      expect(res.body).toEqual(unknown.body);

      const token = ctx.resetTokens.get(email)!;
      expect(token).toBeDefined();
      await ctx.http().post('/api/v1/auth/reset-password').send({ token, newPassword: 'weak' }).expect(400);
      await ctx.http().post('/api/v1/auth/reset-password').send({ token, newPassword: 'N3w-Passw0rd-Value!' }).expect(204);
      await ctx.http().post('/api/v1/auth/reset-password').send({ token, newPassword: 'An0ther-Passw0rd-Val!' }).expect(401);

      await ctx.http().get('/api/v1/auth/me').set(bearer(live.accessToken)).expect(401);
      expect((await login(ctx, email, STRONG_PW, 'beta-hospital')).status).toBe(401);
      expect((await login(ctx, email, 'N3w-Passw0rd-Value!', 'beta-hospital')).status).toBe(200);
    });
  });

  describe('tenant isolation (IDOR/BOLA)', () => {
    let betaUserId: string;
    let betaFacilityId: string;

    beforeAll(async () => {
      const betaAdmin = await ctx.prisma.user.findFirstOrThrow({ where: { email: tenants['beta-hospital'].adminEmail } });
      betaUserId = betaAdmin.id;
      const f = await ctx.http().post('/api/v1/facilities').set(bearer(superToken))
        .send({ name: 'Beta Main', code: 'BETA-MAIN', tenantId: tenants['beta-hospital'].id }).expect(201);
      betaFacilityId = f.body.id;
    });

    it("hides another tenant's users and facilities by ID", async () => {
      const t = await adminToken('alpha-hospital');
      await ctx.http().get(`/api/v1/users/${betaUserId}`).set(bearer(t)).expect(404);
      await ctx.http().get(`/api/v1/facilities/${betaFacilityId}`).set(bearer(t)).expect(404);
      await ctx.http().patch(`/api/v1/facilities/${betaFacilityId}`).set(bearer(t)).send({ name: 'pwned' }).expect(404);
      await ctx.http().patch(`/api/v1/users/${betaUserId}`).set(bearer(t)).send({ isActive: false }).expect(404);
    });

    it('rejects naming a foreign tenantId in query or body', async () => {
      const t = await adminToken('alpha-hospital');
      await ctx.http().get(`/api/v1/users?tenantId=${tenants['beta-hospital'].id}`).set(bearer(t)).expect(404);
      await ctx.http().get(`/api/v1/facilities?tenantId=${tenants['beta-hospital'].id}`).set(bearer(t)).expect(404);
      await ctx.http().post('/api/v1/users').set(bearer(t))
        .send({ email: 'x@y.test', fullName: 'X Y', password: STRONG_PW, role: 'NURSE', tenantId: tenants['beta-hospital'].id })
        .expect(404);
    });

    it('lists only own-tenant data', async () => {
      const t = await adminToken('alpha-hospital');
      const res = await ctx.http().get('/api/v1/users').set(bearer(t)).expect(200);
      expect(res.body.items.every((u: { tenantId: string }) => u.tenantId === tenants['alpha-hospital'].id)).toBe(true);
      const fac = await ctx.http().get('/api/v1/facilities').set(bearer(t)).expect(200);
      expect(fac.body.items).toHaveLength(0);
    });

    it('rejects assigning another tenant\'s facility to a user', async () => {
      const t = await adminToken('alpha-hospital');
      await ctx.http().post('/api/v1/users').set(bearer(t))
        .send({ email: 'fac@alpha.test', fullName: 'Fac User', password: STRONG_PW, role: 'DOCTOR', facilityIds: [betaFacilityId] })
        .expect(400);
    });

    it('requires platform callers to name a tenant', async () => {
      await ctx.http().get('/api/v1/users').set(bearer(superToken)).expect(403);
      await ctx.http().get(`/api/v1/users?tenantId=${tenants['beta-hospital'].id}`).set(bearer(superToken)).expect(200);
    });
  });

  describe('authorization and privilege escalation', () => {
    it('forbids non-platform users from tenant management', async () => {
      const t = await adminToken('alpha-hospital');
      await ctx.http().get('/api/v1/tenants').set(bearer(t)).expect(403);
      await ctx.http().post('/api/v1/tenants').set(bearer(t))
        .send({ name: 'Evil', code: 'evil-hospital', admin: { email: 'e@e.test', fullName: 'Evil', password: STRONG_PW } })
        .expect(403);
    });

    it('prevents hospital admins from creating or granting SUPER_ADMIN', async () => {
      const t = await adminToken('alpha-hospital');
      await ctx.http().post('/api/v1/users').set(bearer(t))
        .send({ email: 'sa@alpha.test', fullName: 'Sneaky', password: STRONG_PW, role: 'SUPER_ADMIN' }).expect(403);
    });

    it('prevents users from changing their own role or status', async () => {
      const t = await adminToken('alpha-hospital');
      const me = await ctx.http().get('/api/v1/auth/me').set(bearer(t)).expect(200);
      await ctx.http().patch(`/api/v1/users/${me.body.id}`).set(bearer(t)).send({ role: 'HOSPITAL_ADMIN' }).expect(403);
      await ctx.http().patch(`/api/v1/users/${me.body.id}`).set(bearer(t)).send({ isActive: false }).expect(403);
    });

    it('blocks a receptionist from admin and clinical operations (server-side)', async () => {
      const admin = await adminToken('alpha-hospital');
      await ctx.http().post('/api/v1/users').set(bearer(admin))
        .send({ email: 'rec@alpha.test', fullName: 'Rec Eption', password: STRONG_PW, role: 'RECEPTIONIST' }).expect(201);
      const rec = (await tokensFor(ctx, 'rec@alpha.test', STRONG_PW, 'alpha-hospital')).accessToken;

      await ctx.http().post('/api/v1/users').set(bearer(rec))
        .send({ email: 'x@alpha.test', fullName: 'X Y', password: STRONG_PW, role: 'NURSE' }).expect(403);
      await ctx.http().post('/api/v1/facilities').set(bearer(rec)).send({ name: 'Nope', code: 'NOPE' }).expect(403);
      const me = await ctx.http().get('/api/v1/auth/me').set(bearer(rec)).expect(200);
      await ctx.http().patch(`/api/v1/users/${me.body.id}`).set(bearer(rec)).send({ role: 'HOSPITAL_ADMIN' }).expect(403);
      expect(me.body.permissions).not.toContain('prescription:create');
    });

    it('applies role changes and deactivation to live sessions immediately', async () => {
      const admin = await adminToken('alpha-hospital');
      const created = await ctx.http().post('/api/v1/users').set(bearer(admin))
        .send({ email: 'temp@alpha.test', fullName: 'Temp User', password: STRONG_PW, role: 'NURSE' }).expect(201);
      const tok = (await tokensFor(ctx, 'temp@alpha.test', STRONG_PW, 'alpha-hospital')).accessToken;
      await ctx.http().get('/api/v1/auth/me').set(bearer(tok)).expect(200);
      await ctx.http().patch(`/api/v1/users/${created.body.id}`).set(bearer(admin)).send({ isActive: false }).expect(200);
      await ctx.http().get('/api/v1/auth/me').set(bearer(tok)).expect(401);
      expect((await login(ctx, 'temp@alpha.test', STRONG_PW, 'alpha-hospital')).status).toBe(401);
    });

    it('rejects weak passwords, unknown fields and duplicate emails', async () => {
      const t = await adminToken('alpha-hospital');
      await ctx.http().post('/api/v1/users').set(bearer(t))
        .send({ email: 'w@alpha.test', fullName: 'Weak Pw', password: 'weakweakweak', role: 'NURSE' }).expect(400);
      await ctx.http().post('/api/v1/users').set(bearer(t))
        .send({ email: 'w2@alpha.test', fullName: 'Extra Field', password: STRONG_PW, role: 'NURSE', isSuperAdmin: true }).expect(400);
      await ctx.http().post('/api/v1/users').set(bearer(t))
        .send({ email: 'rec@alpha.test', fullName: 'Dup Email', password: STRONG_PW, role: 'NURSE' }).expect(409);
    });
  });

  describe('tenant suspension', () => {
    it('blocks existing sessions and new logins without deleting data, and can be reversed', async () => {
      const code = 'beta-hospital';
      const live = (await tokensFor(ctx, tenants[code].adminEmail, 'N3w-Passw0rd-Value!', code));
      await ctx.http().patch(`/api/v1/tenants/${tenants[code].id}/status`).set(bearer(superToken)).send({ status: 'SUSPENDED' }).expect(200);

      await ctx.http().get('/api/v1/auth/me').set(bearer(live.accessToken)).expect(401);
      await ctx.http().post('/api/v1/auth/refresh').send({ refreshToken: live.refreshToken }).expect(401);
      expect((await login(ctx, tenants[code].adminEmail, 'N3w-Passw0rd-Value!', code)).status).toBe(401);
      expect(await ctx.prisma.user.count({ where: { tenantId: tenants[code].id } })).toBeGreaterThan(0);

      await ctx.http().patch(`/api/v1/tenants/${tenants[code].id}/status`).set(bearer(superToken)).send({ status: 'ACTIVE' }).expect(200);
      expect((await login(ctx, tenants[code].adminEmail, 'N3w-Passw0rd-Value!', code)).status).toBe(200);
    });

    it('rejects duplicate tenant codes', async () => {
      await ctx.http().post('/api/v1/tenants').set(bearer(superToken))
        .send({ name: 'Dup', code: 'alpha-hospital', admin: { email: 'd@d.test', fullName: 'Dup Admin', password: STRONG_PW } })
        .expect(409);
    });
  });
});
