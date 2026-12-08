/**
 * Which callers may tell the API the real client address in X-Forwarded-For (Express "trust proxy").
 *
 * The web portal calls the API from its own server, so without this every web user shares one address: one
 * login rate limit for the whole hospital and the wrong IP in the audit log. Only the proxies named here are
 * believed; anyone else (the mobile app, a browser) is identified by its own connection address, so sending a
 * made-up X-Forwarded-For does not get round the rate limit.
 *
 * Accepts: "loopback" (the default: web portal on the same machine), Express names (linklocal, uniquelocal),
 * IP addresses or CIDR ranges, comma-separated; a number of hops; or "false"/"none" to trust nobody.
 */
export function parseTrustProxy(raw: string): string | number | false {
  const v = raw.trim();
  if (!v || /^(false|none)$/i.test(v)) return false;
  if (/^\d+$/.test(v)) return Number(v);
  return v
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .join(', ');
}

/** "true" or "*" would believe X-Forwarded-For from anyone, which defeats the rate limit. */
export const isUnsafeTrustProxy = (raw: string) => /^(true|\*)$/i.test(raw.trim());
