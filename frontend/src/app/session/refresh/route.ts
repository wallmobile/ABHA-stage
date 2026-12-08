import { NextRequest, NextResponse } from 'next/server';
import { API_URL, clearSession, getRefreshToken, setSession, type TokenPair } from '@/lib/session';

// Rotates the session cookies, then returns the user to where they were.
export async function GET(req: NextRequest) {
  const next = req.nextUrl.searchParams.get('next') ?? '/dashboard';
  // Only same-site relative paths: prevents open redirects.
  const safeNext = next.startsWith('/') && !next.startsWith('//') ? next : '/dashboard';

  const refreshToken = await getRefreshToken();
  if (refreshToken) {
    const res = await fetch(`${API_URL}/api/v1/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken }),
      cache: 'no-store',
    });
    if (res.ok) {
      await setSession((await res.json()) as TokenPair);
      return NextResponse.redirect(new URL(safeNext, req.url));
    }
  }
  await clearSession();
  return NextResponse.redirect(new URL('/login?error=expired', req.url));
}
