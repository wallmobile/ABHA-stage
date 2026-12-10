'use client';

/** Browser-side API client. Talks only to the same-origin /api/bff proxy; never holds a token. */
export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public details?: string[],
    /** Machine-readable reason from the server, e.g. POSSIBLE_DUPLICATE. */
    public code?: string,
  ) {
    super(message);
  }
}

type Query = Record<string, string | number | boolean | undefined | null>;

export function toQueryString(q?: Query): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(q ?? {})) {
    if (v !== undefined && v !== null && v !== '') p.set(k, String(v));
  }
  const s = p.toString();
  return s ? `?${s}` : '';
}

export async function apiRequest<T>(
  path: string,
  opts: {
    method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
    body?: unknown;
    query?: Query;
    signal?: AbortSignal;
    headers?: Record<string, string>;
  } = {},
): Promise<T> {
  const res = await fetch(`/api/bff/${path.replace(/^\//, '')}${toQueryString(opts.query)}`, {
    method: opts.method ?? 'GET',
    headers: {
      'x-hms-client': 'admin-web',
      ...opts.headers,
      ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    signal: opts.signal,
    cache: 'no-store',
  });

  if (res.status === 401) {
    // Session is gone and could not be refreshed: back to the sign-in page.
    if (typeof window !== 'undefined') window.location.assign('/login?error=expired');
    throw new ApiError(401, 'Your session has ended.');
  }

  const text = await res.text();
  let data: unknown;
  try {
    data = text ? JSON.parse(text) : undefined;
  } catch {
    data = undefined;
  }
  if (!res.ok) {
    const d = data as { message?: string | string[]; code?: string } | undefined;
    const messages = Array.isArray(d?.message) ? d.message : d?.message ? [d.message] : [];
    throw new ApiError(res.status, messages[0] ?? `Request failed (${res.status})`, messages, d?.code);
  }
  return data as T;
}

/** Sends a multipart form (file upload). The browser sets the multipart boundary itself. */
export async function apiUpload<T>(path: string, form: FormData): Promise<T> {
  const res = await fetch(`/api/bff/${path.replace(/^\//, '')}`, {
    method: 'POST',
    headers: { 'x-hms-client': 'admin-web' },
    body: form,
    cache: 'no-store',
  });
  if (res.status === 401) {
    if (typeof window !== 'undefined') window.location.assign('/login?error=expired');
    throw new ApiError(401, 'Your session has ended.');
  }
  const text = await res.text();
  let data: unknown;
  try {
    data = text ? JSON.parse(text) : undefined;
  } catch {
    data = undefined;
  }
  if (!res.ok) {
    const d = data as { message?: string | string[]; code?: string } | undefined;
    const messages = Array.isArray(d?.message) ? d.message : d?.message ? [d.message] : [];
    throw new ApiError(res.status, messages[0] ?? (res.status === 413 ? 'The file is too large' : `Upload failed (${res.status})`), messages, d?.code);
  }
  return data as T;
}

export interface Paged<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}
