/**
 * The web portal calls the API from its own server. These tests stand in for it: requests arrive over loopback
 * (trusted by default) carrying the user's address in X-Forwarded-For.
 */
import type { TestCtx } from './helpers';

// A low limit so the test can reach it; set before the app modules load (they read it at import time).
process.env.AUTH_RATE_LIMIT = '3';

describe('Client address behind the web portal (e2e)', () => {
  let ctx: TestCtx;
  const attempt = (forwardedFor?: string) => {
    const r = ctx.http().post('/api/v1/auth/login');
    if (forwardedFor) r.set('X-Forwarded-For', forwardedFor);
    // An account that does not exist: counts towards the rate limit without locking any real account.
    return r.send({ email: 'nobody@nowhere.test', password: 'Wrong-Passw0rd!' });
  };

  beforeAll(async () => {
    const { bootstrap } = await import('./helpers');
    ctx = await bootstrap();
  });

  afterAll(async () => {
    await ctx.app.close();
  });

  it('gives each user behind the portal their own login limit', async () => {
    for (let i = 0; i < 3; i++) expect((await attempt('198.51.100.1')).status).toBe(401);
    expect((await attempt('198.51.100.1')).status).toBe(429);
    // Other users of the same portal are not affected.
    expect((await attempt('198.51.100.2')).status).toBe(401);
    expect((await attempt('198.51.100.3')).status).toBe(401);
  });

  it('uses the address the nearest trusted proxy saw, ignoring ones a client made up', async () => {
    // "made-up, real": everything left of the last untrusted hop came from the client and is ignored.
    for (let i = 0; i < 3; i++) await attempt(`10.9.9.${i}, 198.51.100.20`);
    expect((await attempt('10.9.9.99, 198.51.100.20')).status).toBe(429);
  });

  it('records the user address, not the portal server, in the audit log', async () => {
    await attempt('198.51.100.30');
    const row = await ctx.prisma.auditLog.findFirstOrThrow({ where: { action: 'auth.login.failed' }, orderBy: { createdAt: 'desc' } });
    expect(row.ip).toBe('198.51.100.30');
  });
});
