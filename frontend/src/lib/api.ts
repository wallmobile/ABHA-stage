import { redirect } from 'next/navigation';
import { forwardedForCurrentRequest } from './forwarded';
import { API_URL, getAccessToken, getRefreshToken } from './session';

export interface Me {
  id: string;
  email: string;
  fullName: string;
  roles: string[];
  permissions: string[];
  tenant: { id: string; name: string; code: string } | null;
  facilities: { id: string; name: string; code: string; timezone: string }[];
}

export class ApiResponseError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Server-side API call with the session's bearer token.
 * - No session at all: go to /login.
 * - Expired access token but a refresh token exists: bounce through /session/refresh, which rotates cookies.
 */
export async function api<T>(path: string, init: { method?: string; body?: unknown; next?: string } = {}): Promise<T> {
  const token = await getAccessToken();
  if (!token) {
    if (await getRefreshToken()) redirect(`/session/refresh?next=${encodeURIComponent(init.next ?? '/dashboard')}`);
    redirect('/login');
  }
  const res = await fetch(`${API_URL}${path}`, {
    method: init.method ?? 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...(await forwardedForCurrentRequest()),
    },
    body: init.body ? JSON.stringify(init.body) : undefined,
    cache: 'no-store',
  });
  if (res.status === 401) redirect(`/session/refresh?next=${encodeURIComponent(init.next ?? '/dashboard')}`);
  const text = await res.text();
  const data = text ? JSON.parse(text) : undefined;
  if (!res.ok) throw new ApiResponseError(res.status, data?.message ?? 'Request failed');
  return data as T;
}

export const getMe = () => api<Me>('/api/v1/auth/me');
