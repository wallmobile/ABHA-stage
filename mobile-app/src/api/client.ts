import { clearTokens, loadTokens, saveTokens, type Tokens } from './session';

export const API_BASE_URL = process.env.EXPO_PUBLIC_API_URL ?? 'http://10.0.2.2:3000';
const DEFAULT_TIMEOUT_MS = 15_000;

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly correlationId?: string,
    public readonly details?: unknown,
    /** Machine-readable reason from the server, e.g. POSSIBLE_DUPLICATE. */
    public readonly code?: string,
  ) {
    super(message);
  }
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  body?: unknown;
  signal?: AbortSignal;
  headers?: Record<string, string>;
  timeoutMs?: number;
  /** Attach the bearer token and refresh once on 401. Default true. */
  auth?: boolean;
}

// The app registers a handler so a dead session returns the user to the login screen.
let onSessionExpired: (() => void) | undefined;
export const setSessionExpiredHandler = (fn: (() => void) | undefined) => {
  onSessionExpired = fn;
};

let refreshing: Promise<boolean> | undefined;

/** Single-flight: concurrent 401s share one refresh so the rotating refresh token is never replayed. */
function refreshSession(): Promise<boolean> {
  refreshing ??= (async () => {
    try {
      const tokens = await loadTokens();
      if (!tokens) return false;
      const next = await rawFetch<Tokens>('/api/v1/auth/refresh', {
        method: 'POST',
        body: { refreshToken: tokens.refreshToken },
        auth: false,
      });
      await saveTokens({ accessToken: next.accessToken, refreshToken: next.refreshToken });
      return true;
    } catch {
      await clearTokens();
      return false;
    } finally {
      refreshing = undefined;
    }
  })();
  return refreshing;
}

async function rawFetch<T>(path: string, opts: RequestOptions): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  opts.signal?.addEventListener('abort', () => controller.abort());

  const headers: Record<string, string> = { Accept: 'application/json', ...opts.headers };
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  if (opts.auth !== false) {
    const tokens = await loadTokens();
    if (tokens) headers.Authorization = `Bearer ${tokens.accessToken}`;
  }

  try {
    const res = await fetch(`${API_BASE_URL}${path}`, {
      method: opts.method ?? 'GET',
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      signal: controller.signal,
    });
    const text = await res.text();
    const data = text ? JSON.parse(text) : undefined;
    if (!res.ok) throw new ApiError(res.status, data?.message ?? res.statusText, data?.correlationId, data?.candidates ?? data?.details, data?.code);
    return data as T;
  } catch (err) {
    if (err instanceof ApiError) throw err;
    if ((err as Error).name === 'AbortError') throw new ApiError(0, 'Request timed out or was cancelled');
    throw new ApiError(0, 'Network error: unable to reach the server');
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Typed JSON fetch. Never auto-retries on network failure (writes aren't assumed idempotent).
 * A 401 means the server rejected the request before acting, so one retry after a token refresh is safe.
 */
export async function apiFetch<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  try {
    return await rawFetch<T>(path, opts);
  } catch (err) {
    if (!(err instanceof ApiError) || err.status !== 401 || opts.auth === false) throw err;
    if (await refreshSession()) return rawFetch<T>(path, opts);
    onSessionExpired?.();
    throw err;
  }
}
