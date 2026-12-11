/**
 * The address we register with ABDM as our callback URL. ABDM adds its own paths (/api/v3/...) to it, so it is an
 * origin, optionally with a path prefix. It must be reachable from the public internet and must be HTTPS.
 */
export type CallbackUrlCheck = { ok: true; url: string } | { ok: false; reason: string };

const PRIVATE_V4 = [/^10\./, /^127\./, /^169\.254\./, /^192\.168\./, /^172\.(1[6-9]|2\d|3[01])\./, /^0\./, /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./];
const LOCAL_SUFFIXES = ['.local', '.localhost', '.internal', '.invalid', '.test', '.lan', '.home.arpa'];

export function checkCallbackUrl(raw: unknown): CallbackUrlCheck {
  if (typeof raw !== 'string' || !raw.trim()) return { ok: false, reason: 'No callback address is configured (ABDM_CALLBACK_BASE_URL)' };
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return { ok: false, reason: 'The callback address is not a valid URL' };
  }
  if (u.protocol !== 'https:') return { ok: false, reason: 'The callback address must use HTTPS' };
  if (u.username || u.password) return { ok: false, reason: 'The callback address must not contain a user name or password' };
  if (u.search || u.hash) return { ok: false, reason: 'The callback address must not carry a query string or fragment' };
  const host = u.hostname.toLowerCase().replace(/\.$/, '');
  if (host === 'localhost' || LOCAL_SUFFIXES.some((s) => host.endsWith(s)) || !host.includes('.') && !host.startsWith('[')) {
    return { ok: false, reason: 'The callback address must be a public host name, not a local or placeholder one' };
  }
  if (host.startsWith('[') || PRIVATE_V4.some((r) => r.test(host))) {
    return { ok: false, reason: 'The callback address must not be a private, loopback or IPv6 literal address' };
  }
  return { ok: true, url: u.toString().replace(/\/+$/, '') };
}

/** True when the url ABDM reports is the one we configured (a trailing slash does not matter). */
export const sameCallbackUrl = (a: unknown, b: unknown) =>
  typeof a === 'string' && typeof b === 'string' && a.trim().replace(/\/+$/, '').toLowerCase() === b.trim().replace(/\/+$/, '').toLowerCase();
