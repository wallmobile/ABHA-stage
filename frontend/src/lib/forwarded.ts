import { headers } from 'next/headers';

/**
 * The API sees every portal request coming from this web server. Passing on X-Forwarded-For lets it rate-limit
 * and audit by the real user's address instead of treating all users as one.
 *
 * The value is what this server received: the address of the browser's connection (Next.js fills it in), or
 * what a reverse proxy in front of the portal set. In production, that proxy must overwrite the header with the
 * client address (nginx: `proxy_set_header X-Forwarded-For $remote_addr;`) so a browser cannot choose its own.
 */
export function forwardedFor(value: string | null | undefined): Record<string, string> {
  const v = value?.trim();
  return v ? { 'X-Forwarded-For': v } : {};
}

/** For server actions and server components, which have no request object. */
export async function forwardedForCurrentRequest(): Promise<Record<string, string>> {
  return forwardedFor((await headers()).get('x-forwarded-for'));
}
