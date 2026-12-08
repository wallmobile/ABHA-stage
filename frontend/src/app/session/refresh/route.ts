import { NextRequest, NextResponse } from 'next/server';
import { refreshOnce } from '@/lib/refresh';
import { clearSession, getRefreshToken, setSession } from '@/lib/session';

// Rotates the session cookies, then returns the user to where they were.
export async function GET(req: NextRequest) {
  const next = req.nextUrl.searchParams.get('next') ?? '/dashboard';
  // Only same-site relative paths: prevents open redirects.
  const safeNext = next.startsWith('/') && !next.startsWith('//') ? next : '/dashboard';

  const refreshToken = await getRefreshToken();
  if (refreshToken) {
    const outcome = await refreshOnce(refreshToken, req.headers.get('x-forwarded-for'));
    if (outcome.kind === 'ok') {
      await setSession(outcome.pair);
      return NextResponse.redirect(new URL(safeNext, req.url));
    }
    // Keep the cookies: the session may well be fine once the server is reachable again.
    if (outcome.kind === 'unavailable') return NextResponse.redirect(new URL('/login?error=unavailable', req.url));
  }
  await clearSession();
  return NextResponse.redirect(new URL('/login?error=expired', req.url));
}
