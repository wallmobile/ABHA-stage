import { randomBytes } from 'node:crypto';
import { ABDM_FETCH } from '../src/abdm/client/abdm-client';
import { AbdmSettings } from '../src/abdm/settings';
import { STRONG_PW, SUPER, TestCtx, bearer, bootstrap, tokensFor } from './helpers';

const json = (status: number, body: unknown = {}) =>
  new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** Routes the real client's calls to a fake gateway that records them. Not ABDM: it proves our wiring, not connectivity. */
function fakeGateway() {
  const calls: { url: string; method: string; headers: Record<string, string>; body: any }[] = [];
  let bridge: any = undefined;
  const fetch = async (url: string, init: RequestInit) => {
    const headers = init.headers as Record<string, string>;
    const body = init.body ? JSON.parse(init.body as string) : undefined;
    calls.push({ url, method: init.method ?? 'GET', headers, body });
    const path = new URL(url).pathname;
    if (path.endsWith('/gateway/v3/sessions')) return json(202, { accessToken: 'fake-access-token-do-not-leak', expiresIn: 1200, refreshToken: 'fake-refresh-token', refreshExpiresIn: 1800, tokenType: 'bearer' });
    if (path.endsWith('/gateway/v3/bridge/url')) { bridge = { id: 'b-1', name: 'Test bridge', url: body.url, active: true, blocklisted: false }; return json(202); }
    if (path.endsWith('/gateway/v3/bridge-services')) return bridge ? json(200, { bridge, services: [{ id: 's1', name: 'HOSP', types: ['HIP'], active: true, endpoints: { hipEndpoints: [{ use: 'x', address: 'y' }] } }] }) : json(204);
    if (path.endsWith('/public/certificate')) {
      const { generateKeyPairSync } = await import('node:crypto');
      const der = generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
      return json(200, { publicKey: der, encryptionAlgorithm: 'RSA/ECB/OAEPWithSHA-1AndMGF1Padding' });
    }
    return json(404, { code: 'X', message: 'unexpected call' });
  };
  return { fetch, calls };
}

const stubConfig = (values: Record<string, unknown>) => ({ get: (k: string) => values[k] });
const DATA_KEY = randomBytes(32).toString('base64');

describe('ABDM bridge and diagnostics, real (non-mock) mode against a recording fake gateway (e2e)', () => {
  let ctx: TestCtx;
  let platform: string;
  let hospitalAdmin: string;
  const gw = fakeGateway();
  const post = (path: string, token: string, body: object = {}) => ctx.http().post(path).set(bearer(token)).send(body);
  const get = (path: string, token: string) => ctx.http().get(path).set(bearer(token));

  beforeAll(async () => {
    ctx = await bootstrap((b) =>
      b
        .overrideProvider(AbdmSettings)
        .useValue(new AbdmSettings(stubConfig({
          ABDM_MODE: 'sandbox', NODE_ENV: 'test', ABDM_CLIENT_ID: 'cid', ABDM_CLIENT_SECRET: 'csecret', ABDM_DATA_KEY: DATA_KEY,
          ABDM_CALLBACK_BASE_URL: 'https://hospital.example.org/', ABDM_SHARE_TOKEN_EXPIRY_SECONDS: 3600,
        }) as never))
        .overrideProvider(ABDM_FETCH)
        .useValue(gw.fetch),
    );
    platform = (await tokensFor(ctx, SUPER.email, SUPER.password)).accessToken;
    await ctx.http().post('/api/v1/tenants').set(bearer(platform)).send({ name: 'bridge-h', code: 'bridge-h', admin: { email: 'admin@bridge-h.test', fullName: 'Admin', password: STRONG_PW } }).expect(201);
    hospitalAdmin = (await tokensFor(ctx, 'admin@bridge-h.test', STRONG_PW, 'bridge-h')).accessToken;
  });
  afterAll(async () => { await ctx.app.close(); });
  beforeEach(() => { gw.calls.length = 0; });

  it('is for the platform administrator only', async () => {
    for (const [method, path] of [['post', '/api/v1/abdm/bridge/register'], ['get', '/api/v1/abdm/bridge/status'], ['get', '/api/v1/abdm/diagnostics']] as const) {
      await ctx.http()[method](path).expect(401);
      await ctx.http()[method](path).set(bearer(hospitalAdmin)).send(method === 'post' ? { confirm: true } : undefined).expect(403);
    }
    expect(gw.calls).toHaveLength(0);
  });

  it('registers nothing without confirm=true', async () => {
    const r = await post('/api/v1/abdm/bridge/register', platform, {}).expect(400);
    expect(gw.calls).toHaveLength(0);
    const r2 = await post('/api/v1/abdm/bridge/register', platform, { confirm: false }).expect(422);
    expect(r2.body.code).toBe('ABDM_BRIDGE_CONFIRM_REQUIRED');
    expect(r2.body.message).toContain('https://hospital.example.org');
    expect(gw.calls).toHaveLength(0);
    expect(r.body).toBeDefined();
  });

  it('reports no bridge before registration (ABDM answers 204)', async () => {
    const r = await get('/api/v1/abdm/bridge/status', platform).expect(200);
    expect(r.body).toMatchObject({ registered: false, bridge: null, services: [] });
    const status = gw.calls.find((c) => c.url.endsWith('/bridge-services'))!;
    expect(status).toMatchObject({ method: 'GET', url: 'https://dev.abdm.gov.in/api/hiecm/gateway/v3/bridge-services' });
    expect(status.headers).toMatchObject({ 'X-CM-ID': 'sbx', Authorization: 'Bearer fake-access-token-do-not-leak' });
    expect(status.headers['REQUEST-ID']).toBeTruthy();
    expect(status.headers.TIMESTAMP).toBeTruthy();
  });

  it('registers the configured HTTPS address with one PATCH when confirmed, then shows what ABDM holds', async () => {
    const r = await post('/api/v1/abdm/bridge/register', platform, { confirm: true }).expect(200);
    expect(r.body).toMatchObject({ accepted: true, registeredUrl: 'https://hospital.example.org', mode: 'sandbox' });
    const patches = gw.calls.filter((c) => c.method === 'PATCH');
    expect(patches).toHaveLength(1);
    expect(patches[0]).toMatchObject({ url: 'https://dev.abdm.gov.in/api/hiecm/gateway/v3/bridge/url', body: { url: 'https://hospital.example.org' } });
    expect(patches[0]!.headers).toMatchObject({ 'X-CM-ID': 'sbx', 'Content-Type': 'application/json' });
    expect(JSON.stringify(r.body)).not.toContain('fake-access-token');

    const s = await get('/api/v1/abdm/bridge/status', platform).expect(200);
    expect(s.body).toMatchObject({ registered: true, matchesConfiguredUrl: true, bridge: { id: 'b-1', active: true, blocklisted: false } });
    expect(s.body.services).toEqual([{ id: 's1', name: 'HOSP', types: ['HIP'], active: true, endpoints: { hipEndpoints: 1 } }]);
    expect(await ctx.prisma.auditLog.count({ where: { action: 'abdm.bridge.register' } })).toBe(1);
  });

  it('diagnostics: configuration only unless live is asked for, and no secret ever appears', async () => {
    const d = await get('/api/v1/abdm/diagnostics', platform).expect(200);
    expect(d.body).toMatchObject({ mode: 'sandbox', certified: false, live: null, configurationComplete: true, config: { clientIdPresent: true, clientSecretPresent: true, dataKeyValid: true, gatewayHost: 'dev.abdm.gov.in' } });
    expect(gw.calls).toHaveLength(0);
  });

  it('diagnostics?live=true makes the two real calls and returns status and timing only', async () => {
    const d = await get('/api/v1/abdm/diagnostics?live=true', platform).expect(200);
    expect(d.body.live.gatewaySession).toMatchObject({ ok: true, latencyMs: expect.any(Number) });
    expect(d.body.live.certificate).toMatchObject({ ok: true, algorithm: 'RSA/ECB/OAEPWithSHA-1AndMGF1Padding' });
    const text = JSON.stringify(d.body);
    for (const secret of ['fake-access-token', 'fake-refresh-token', 'csecret', DATA_KEY, 'BEGIN']) expect(text).not.toContain(secret);
    const paths = gw.calls.map((c) => new URL(c.url).pathname);
    expect(paths).toEqual(['/api/hiecm/gateway/v3/sessions', '/abha/api/v3/profile/public/certificate']);
    // The session body carries the credentials to ABDM, which is the point of the call; the answer to us does not.
    expect(gw.calls[0]!.body).toEqual({ clientId: 'cid', clientSecret: 'csecret', grantType: 'client_credentials' });
  });
});

describe('ABDM bridge and diagnostics in mock mode (e2e)', () => {
  let ctx: TestCtx;
  let platform: string;

  beforeAll(async () => {
    ctx = await bootstrap();
    platform = (await tokensFor(ctx, SUPER.email, SUPER.password)).accessToken;
  });
  afterAll(async () => { await ctx.app.close(); });

  it('refuses both bridge operations and live diagnostics, and sends nothing', async () => {
    const before = await ctx.prisma.abdmLog.count();
    for (const r of [
      await ctx.http().post('/api/v1/abdm/bridge/register').set(bearer(platform)).send({ confirm: true }).expect(409),
      await ctx.http().get('/api/v1/abdm/bridge/status').set(bearer(platform)).expect(409),
      await ctx.http().get('/api/v1/abdm/diagnostics?live=true').set(bearer(platform)).expect(409),
    ]) expect(r.body.code).toBe('ABDM_MOCK_MODE');
    expect(await ctx.prisma.abdmLog.count()).toBe(before);
  });

  it('still shows configuration in mock mode, labelled as proving nothing', async () => {
    const d = (await ctx.http().get('/api/v1/abdm/diagnostics').set(bearer(platform)).expect(200)).body;
    expect(d).toMatchObject({ mode: 'mock', live: null, configurationComplete: false, certified: false });
    expect(d.checks.find((c: { code: string }) => c.code === 'MODE').ok).toBe(false);
    expect(JSON.stringify(d)).not.toContain('mock-secret');
  });
});
