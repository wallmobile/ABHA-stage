import { NextRequest, NextResponse } from 'next/server';
import { forwardedFor } from '@/lib/forwarded';
import { refreshOnce } from '@/lib/refresh';
import { API_URL, clearSession, getAccessToken, getRefreshToken, setSession } from '@/lib/session';

/**
 * Same-origin proxy between the browser and the API. The browser never sees a token: they live in
 * httpOnly cookies and are attached here, server-side. Only an allow-list of resources is reachable
 * (auth endpoints are deliberately not, login/logout have their own server actions).
 */
const ALLOWED = new RegExp(
  '^(dashboard|reports|tenants|facilities|users|patients|appointments|doctors|audit-logs|encounters|lab-orders|' +
    'prescriptions|pharmacy|invoices|payments|refunds|allergies|history|attachments|departments|admissions|discharge-summaries|fhir-documents|care-contexts|health|abdm|auth/me)(/|$)',
);
const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
/** JSON for everything except file uploads, whose multipart boundary must reach the API unchanged. */
const bodyType = (raw: string | null) => (raw && /^multipart\/form-data;\s*boundary=/i.test(raw) ? raw : 'application/json');
/** Headers the API sets on served files that must survive the proxy. */
const PASS_HEADERS = ['content-disposition', 'x-content-type-options', 'content-security-policy'];

/** Returns a new access token, or the response to send when there is none. */
async function refresh(clientAddress: string | null): Promise<string | NextResponse> {
  const unauthorized = () => NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
  const refreshToken = await getRefreshToken();
  if (!refreshToken) return unauthorized();
  const outcome = await refreshOnce(refreshToken, clientAddress);
  if (outcome.kind === 'unavailable') {
    // Not a 401: the browser would treat that as "signed out".
    return NextResponse.json({ message: 'The server is busy. Please try again.' }, { status: 503 });
  }
  if (outcome.kind === 'rejected') {
    await clearSession();
    return unauthorized();
  }
  await setSession(outcome.pair);
  return outcome.pair.accessToken;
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

  const raw = MUTATING.has(req.method) ? await req.arrayBuffer() : undefined;
  const body = raw?.byteLength ? raw : undefined;
  const contentType = bodyType(req.headers.get('content-type'));
  const call = (token: string) =>
    fetch(`${API_URL}/api/v1/${target}${req.nextUrl.search}`, {
      method: req.method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body ? { 'Content-Type': contentType } : {}),
        ...forwardedFor(clientAddress),
        // Lets the API de-duplicate retried bookings and payments.
        ...(req.headers.get('idempotency-key') ? { 'Idempotency-Key': req.headers.get('idempotency-key')! } : {}),
      },
      body,
      cache: 'no-store',
    });

  const clientAddress = req.headers.get('x-forwarded-for');
  const token = (await getAccessToken()) ?? (await refresh(clientAddress));
  if (token instanceof NextResponse) return token;

  let upstream = await call(token);
  if (upstream.status === 401) {
    const renewed = await refresh(clientAddress);
    if (renewed instanceof NextResponse) return renewed;
    upstream = await call(renewed);
  }

  // Bytes, not text: PDFs and images must pass through unchanged.
  const bytes = await upstream.arrayBuffer();
  const headers: Record<string, string> = { 'Content-Type': upstream.headers.get('content-type') ?? 'application/json', 'Cache-Control': 'no-store' };
  for (const name of PASS_HEADERS) {
    const value = upstream.headers.get(name);
    if (value) headers[name] = value;
  }
  return new NextResponse(bytes.byteLength ? bytes : null, { status: upstream.status, headers });
}

export const GET = handle;
export const POST = handle;
export const PATCH = handle;
export const PUT = handle;
export const DELETE = handle;
