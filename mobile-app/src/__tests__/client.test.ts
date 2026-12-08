import { ApiError, apiFetch, setSessionExpiredHandler } from '../api/client';

const store: Record<string, string> = {};
jest.mock('expo-secure-store', () => ({
  setItemAsync: async (k: string, v: string) => void (store[k] = v),
  getItemAsync: async (k: string) => store[k] ?? null,
  deleteItemAsync: async (k: string) => void delete store[k],
}));

const json = (status: number, body: unknown) =>
  Promise.resolve({ ok: status < 400, status, statusText: 'x', text: async () => JSON.stringify(body) } as Response);

describe('apiFetch session handling', () => {
  beforeEach(() => {
    for (const k of Object.keys(store)) delete store[k];
    store['hms.accessToken'] = 'old-access';
    store['hms.refreshToken'] = 'old-refresh';
  });
  afterEach(() => jest.restoreAllMocks());

  it('refreshes once on 401, retries with the new token, and stores the rotated pair', async () => {
    const calls: { url: string; auth?: string }[] = [];
    jest.spyOn(globalThis, 'fetch').mockImplementation((url, init) => {
      const h = (init?.headers ?? {}) as Record<string, string>;
      calls.push({ url: String(url), auth: h.Authorization });
      if (String(url).endsWith('/auth/refresh')) return json(200, { accessToken: 'new-access', refreshToken: 'new-refresh' });
      return h.Authorization === 'Bearer new-access' ? json(200, { ok: true }) : json(401, { message: 'Unauthorized' });
    });

    await expect(apiFetch('/api/v1/auth/me')).resolves.toEqual({ ok: true });
    expect(store['hms.refreshToken']).toBe('new-refresh');
    expect(calls.filter((c) => c.url.endsWith('/auth/refresh'))).toHaveLength(1);
  });

  it('shares one refresh between concurrent 401s', async () => {
    let refreshCalls = 0;
    jest.spyOn(globalThis, 'fetch').mockImplementation((url, init) => {
      const h = (init?.headers ?? {}) as Record<string, string>;
      if (String(url).endsWith('/auth/refresh')) {
        refreshCalls++;
        return json(200, { accessToken: 'new-access', refreshToken: 'new-refresh' });
      }
      return h.Authorization === 'Bearer new-access' ? json(200, {}) : json(401, { message: 'Unauthorized' });
    });
    await Promise.all([apiFetch('/a'), apiFetch('/b'), apiFetch('/c')]);
    expect(refreshCalls).toBe(1);
  });

  it('clears tokens and signals expiry when refresh fails', async () => {
    const expired = jest.fn();
    setSessionExpiredHandler(expired);
    jest.spyOn(globalThis, 'fetch').mockImplementation(() => json(401, { message: 'Unauthorized' }));

    await expect(apiFetch('/api/v1/auth/me')).rejects.toBeInstanceOf(ApiError);
    expect(expired).toHaveBeenCalled();
    expect(store['hms.accessToken']).toBeUndefined();
    setSessionExpiredHandler(undefined);
  });

  it('does not retry or refresh for unauthenticated calls', async () => {
    const spy = jest.spyOn(globalThis, 'fetch').mockImplementation(() => json(401, { message: 'Invalid credentials' }));
    await expect(apiFetch('/api/v1/auth/login', { method: 'POST', auth: false, body: {} })).rejects.toMatchObject({ status: 401 });
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('reports network failures without retrying', async () => {
    const spy = jest.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Network request failed'));
    await expect(apiFetch('/x', { method: 'POST', body: {} })).rejects.toMatchObject({ status: 0 });
    expect(spy).toHaveBeenCalledTimes(1);
  });
});
