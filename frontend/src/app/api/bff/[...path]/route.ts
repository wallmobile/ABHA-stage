import { NextRequest, NextResponse } from 'next/server';
import { API_URL, clearSession, getAccessToken, getRefreshToken, setSession, type TokenPair } from '@/lib/session';

/**
 * Same-origin proxy between the browser and the API. The browser never sees a token: they live in
 * httpOnly cookies and are attached here, server-side. Only an allow-list of resources is reachable
 * (auth endpoints are deliberately not, login/logout have their own server actions).
 */
const ALLOWED = new RegExp(
  '^(dashboard|reports|tenants|facilities|users|patients|appointments|doctors|audit-logs|encounters|lab-orders|' +
    'prescriptions|pharmacy|invoices|payments|refunds|health|abdm|auth/me)(/|$)',
);
const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

async function refresh(): Promise<string | null> {
  const refreshToken = await getRefreshToken();
  if (!refreshToken) return null;
  const res = await fetch(`${API_URL}/api/v1/auth/refresh`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ refreshToken }),
    cache: 'no-store',
  });
  if (!res.ok) {
    await clearSession();
    return null;
  }
  const pair = (await res.json()) as TokenPair;
  await setSession(pair);
  return pair.accessToken;
}

async function handle(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  const { path } = await ctx.params;
  const target = path.join('/');
  if (!ALLOWED.test(target) || target.includes('..')) {
    return NextResponse.json({ message: 'Not found' }, { status: 404 });
  }
  // Cookies are SameSite=strict; the custom header is a second CSRF barrier for state-changing calls.
  if (MUTATING.has(req.method) && req.headers.get('x-hms-client') !== 'admin-web') {
    return NextResponse.json({ message: 'Forbidden' }, { status: 403 });
  }

  const body = MUTATING.has(req.method) ? await req.text() : undefined;
  const call = (token: string) =>
    fetch(`${API_URL}/api/v1/${target}${req.nextUrl.search}`, {
      method: req.method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        'X-Forwarded-For': req.headers.get('x-forwarded-for') ?? '',
        // Lets the API de-duplicate retried bookings and payments.
        ...(req.headers.get('idempotency-key') ? { 'Idempotency-Key': req.headers.get('idempotency-key')! } : {}),
      },
      body,
      cache: 'no-store',
    });

  let token = (await getAccessToken()) ?? (await refresh());
  if (!token) return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });

  let upstream = await call(token);
  if (upstream.status === 401) {
    const renewed = await refresh();
    if (!renewed) return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
    token = renewed;
    upstream = await call(token);
  }

  const text = await upstream.text();
  return new NextResponse(text || null, {
    status: upstream.status,
    headers: { 'Content-Type': upstream.headers.get('content-type') ?? 'application/json', 'Cache-Control': 'no-store' },
  });
}

export const GET = handle;
export const POST = handle;
export const PATCH = handle;
export const PUT = handle;
export const DELETE = handle;
