import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const session = vi.hoisted(() => ({
  access: undefined as string | undefined,
  refresh: undefined as string | undefined,
  setSession: vi.fn(),
  clearSession: vi.fn(),
}));

vi.mock('@/lib/session', () => ({
  API_URL: 'http://api.test',
  getAccessToken: async () => session.access,
  getRefreshToken: async () => session.refresh,
  setSession: session.setSession,
  clearSession: session.clearSession,
}));

import { resetRefreshCache } from '@/lib/refresh';
import { GET, POST } from './[...path]/route';

const call = (method: 'GET' | 'POST', path: string, headers: Record<string, string> = {}, body?: string) =>
  (method === 'GET' ? GET : POST)(new NextRequest(`http://web.test/api/bff/${path}`, { method, headers, body }), {
    params: Promise.resolve({ path: path.split('/') }),
  });

describe('BFF proxy', () => {
  const upstream = vi.fn();

  beforeEach(() => {
    resetRefreshCache();
    session.access = 'access-1';
    session.refresh = 'refresh-1';
    session.setSession.mockReset();
    session.clearSession.mockReset();
    upstream.mockReset();
    vi.stubGlobal('fetch', upstream);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('refuses paths outside the allow-list (auth endpoints are not proxied)', async () => {
    expect((await call('GET', 'auth/login')).status).toBe(404);
    expect((await call('GET', 'auth/refresh')).status).toBe(404);
    expect(upstream).not.toHaveBeenCalled();
  });

  it('rejects state-changing calls without the client header (CSRF barrier)', async () => {
    const res = await call('POST', 'users', { 'content-type': 'application/json' }, '{}');
    expect(res.status).toBe(403);
    expect(upstream).not.toHaveBeenCalled();
  });

  it('attaches the bearer token from the cookie and never forwards it to the browser', async () => {
    upstream.mockResolvedValueOnce(new Response(JSON.stringify({ items: [] }), { status: 200 }));
    const res = await call('GET', 'patients');
    expect(res.status).toBe(200);
    const [url, init] = upstream.mock.calls[0]!;
    expect(url).toBe('http://api.test/api/v1/patients');
    expect(init.headers.Authorization).toBe('Bearer access-1');
    expect(JSON.stringify([...res.headers])).not.toContain('access-1');
  });

  it('forwards the Idempotency-Key so retried bookings are de-duplicated by the API', async () => {
    upstream.mockResolvedValueOnce(new Response('{}', { status: 201 }));
    await call('POST', 'appointments', { 'x-hms-client': 'admin-web', 'idempotency-key': 'key-123', 'content-type': 'application/json' }, '{}');
    expect(upstream.mock.calls[0]![1].headers['Idempotency-Key']).toBe('key-123');
  });

  it('returns 401 when there is no session at all', async () => {
    session.access = undefined;
    session.refresh = undefined;
    expect((await call('GET', 'patients')).status).toBe(401);
    expect(upstream).not.toHaveBeenCalled();
  });

  it('refreshes once on 401 and retries with the new token', async () => {
    upstream
      .mockResolvedValueOnce(new Response('{}', { status: 401 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ accessToken: 'access-2', refreshToken: 'refresh-2', expiresIn: 900 }), { status: 200 }),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    const res = await call('GET', 'facilities');
    expect(res.status).toBe(200);
    expect(session.setSession).toHaveBeenCalledOnce();
    expect(upstream.mock.calls[2]![1].headers.Authorization).toBe('Bearer access-2');
  });

  it('clears the session and returns 401 when refresh fails', async () => {
    upstream.mockResolvedValueOnce(new Response('{}', { status: 401 })).mockResolvedValueOnce(new Response('{}', { status: 401 }));
    const res = await call('GET', 'facilities');
    expect(res.status).toBe(401);
    expect(session.clearSession).toHaveBeenCalledOnce();
  });

  const pair = () => new Response(JSON.stringify({ accessToken: 'access-2', refreshToken: 'refresh-2', expiresIn: 900 }), { status: 200 });
  const refreshCalls = () => upstream.mock.calls.filter(([url]) => String(url).endsWith('/auth/refresh')).length;
  const apiThenRefresh = (refreshResponse: () => Response) =>
    upstream.mockImplementation(async (url: string) => (url.endsWith('/auth/refresh') ? refreshResponse() : new Response('{}', { status: 200 })));

  it('shares one refresh between parallel and late requests, so the single-use token is never replayed', async () => {
    session.access = undefined;
    apiThenRefresh(pair);
    const results = await Promise.all(Array.from({ length: 5 }, () => call('GET', 'patients')));
    results.push(await call('GET', 'patients'));
    expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200, 200, 200]);
    expect(refreshCalls()).toBe(1);
    expect(session.clearSession).not.toHaveBeenCalled();
  });

  it.each([429, 503])('keeps the session when refresh answers %i, and retries next time', async (status) => {
    session.access = undefined;
    apiThenRefresh(() => new Response('{}', { status }));
    expect((await call('GET', 'patients')).status).toBe(503);
    expect(session.clearSession).not.toHaveBeenCalled();
    apiThenRefresh(pair);
    expect((await call('GET', 'patients')).status).toBe(200);
    expect(refreshCalls()).toBe(2);
  });

  it('passes the client address on to the API, including on refresh, and sends none when it has none', async () => {
    session.access = undefined;
    apiThenRefresh(pair);
    await call('GET', 'patients', { 'x-forwarded-for': '203.0.113.7' });
    for (const [, init] of upstream.mock.calls) expect(init.headers['X-Forwarded-For']).toBe('203.0.113.7');
    upstream.mockClear();
    resetRefreshCache();
    session.access = 'access-1';
    await call('GET', 'patients');
    expect('X-Forwarded-For' in upstream.mock.calls[0]![1].headers).toBe(false);
  });

  it('passes binary files through byte for byte, with their file name', async () => {
    const bytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0xe2, 0x00, 0xff, 0x80]);
    upstream.mockResolvedValueOnce(
      new Response(bytes, { status: 200, headers: { 'content-type': 'application/pdf', 'content-disposition': 'inline; filename="rx.pdf"' } }),
    );
    const res = await call('GET', 'prescriptions/00000000-0000-0000-0000-000000000000/pdf');
    expect(res.headers.get('content-type')).toBe('application/pdf');
    expect(res.headers.get('content-disposition')).toBe('inline; filename="rx.pdf"');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(bytes);
  });

  it('forwards file uploads as multipart bytes with their boundary, and anything else as JSON', async () => {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x00, 0xff])], { type: 'application/pdf' }), 'r.pdf');
    form.append('title', 'CBC report');
    const multipart = new Request('http://x', { method: 'POST', body: form });
    const type = multipart.headers.get('content-type')!;
    const sent = new Uint8Array(await multipart.arrayBuffer());
    upstream.mockImplementation(async () => new Response('{}', { status: 201 }));
    await POST(
      new NextRequest('http://web.test/api/bff/lab-orders/x/attachments', {
        method: 'POST', headers: { 'x-hms-client': 'admin-web', 'content-type': type }, body: sent,
      }),
      { params: Promise.resolve({ path: ['lab-orders', 'x', 'attachments'] }) },
    );
    const [, init] = upstream.mock.calls[0]!;
    expect(init.headers['Content-Type']).toBe(type);
    expect(new Uint8Array(init.body as ArrayBuffer)).toEqual(sent);

    await call('POST', 'patients', { 'x-hms-client': 'admin-web', 'content-type': 'text/plain' }, '{"a":1}');
    expect(upstream.mock.calls[1]![1].headers['Content-Type']).toBe('application/json');
  });

  it('keeps the protective headers the API sets on served files', async () => {
    upstream.mockResolvedValueOnce(
      new Response(new Uint8Array([0x89, 0x50]), {
        status: 200,
        headers: { 'content-type': 'image/png', 'x-content-type-options': 'nosniff', 'content-security-policy': 'sandbox' },
      }),
    );
    const res = await call('GET', 'attachments/00000000-0000-0000-0000-000000000000');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('content-security-policy')).toBe('sandbox');
  });

  it('passes API error bodies and statuses through unchanged', async () => {
    upstream.mockResolvedValueOnce(new Response(JSON.stringify({ message: 'Not found' }), { status: 404 }));
    const res = await call('GET', 'patients/00000000-0000-0000-0000-000000000000');
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ message: 'Not found' });
  });
});
