import { cookies } from 'next/headers';

// Tokens live only in httpOnly cookies set by the server; browser JavaScript never sees them.
export const API_URL = process.env.API_URL ?? 'http://localhost:3000';
const ACCESS = 'hms_at';
const REFRESH = 'hms_rt';
const secure = process.env.NODE_ENV === 'production';

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}

export async function setSession(t: TokenPair) {
  const jar = await cookies();
  const base = { httpOnly: true, secure, sameSite: 'strict' as const, path: '/' };
  jar.set(ACCESS, t.accessToken, { ...base, maxAge: t.expiresIn });
  jar.set(REFRESH, t.refreshToken, { ...base, maxAge: 14 * 86_400 });
}

export async function clearSession() {
  const jar = await cookies();
  jar.delete(ACCESS);
  jar.delete(REFRESH);
}

export async function getAccessToken() {
  return (await cookies()).get(ACCESS)?.value;
}

export async function getRefreshToken() {
  return (await cookies()).get(REFRESH)?.value;
}
