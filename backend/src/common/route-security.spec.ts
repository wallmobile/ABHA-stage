import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Every route needs a signed-in user unless it is listed here. A route added with @Public() fails this test until
 * someone has reviewed it and added it below, together with what protects it instead of a login.
 */
const PUBLIC: Record<string, { count: number; protectedBy: string }> = {
  'auth/auth.controller.ts': { count: 4, protectedBy: 'sign-in, refresh and password reset: rate limited, no data returned without valid credentials' },
  'health/health.controller.ts': { count: 1, protectedBy: 'class-level: two routes that return only "ok"' },
  'abdm/callback.controller.ts': { count: 1, protectedBy: 'scan and share (M1): bearer token, recent timestamp, a facility and counter we serve' },
  'abdm/hiu/hiu-callback.controller.ts': { count: 6, protectedBy: 'M3 callbacks: bearer token, REQUEST-ID, recent timestamp, an HIU we serve, and for answers a REQUEST-ID we sent; the data push also needs the secret in its address' },
  'abdm/hip/hiecm-callback.controller.ts': { count: 9, protectedBy: 'M2 callbacks: bearer token, REQUEST-ID, recent timestamp, a HIP we serve, and for answers a REQUEST-ID we sent' },
};

function controllers(dir: string, out: string[] = []) {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) controllers(p, out);
    else if (/\.controller\.ts$/.test(f)) out.push(p);
  }
  return out;
}

describe('route security', () => {
  const found = Object.fromEntries(
    controllers(join(__dirname, '..'))
      .map((p) => [p.replace(/\\/g, '/').split('/src/')[1]!, (readFileSync(p, 'utf8').match(/@Public\(\)/g) ?? []).length] as const)
      .filter(([, n]) => n > 0),
  );

  it('has no public route that has not been reviewed', () => {
    expect(found).toEqual(Object.fromEntries(Object.entries(PUBLIC).map(([f, v]) => [f, v.count])));
  });

  it('keeps every callback behind its checks: each public M2 route goes through a service that verifies the request', () => {
    const src = readFileSync(join(__dirname, '../abdm/hip/hiecm-callback.controller.ts'), 'utf8');
    // Handlers only forward to receive(), where the token, request id, time and facility are checked.
    expect((src.match(/\.receive\(/g) ?? []).length).toBeGreaterThanOrEqual(3);
    for (const check of ['linking.receive', 'users.receive', 'dataFlow.receive']) expect(src).toContain(check);
  });
});
