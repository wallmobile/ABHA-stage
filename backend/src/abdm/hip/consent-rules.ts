import { isIP } from 'node:net';

/**
 * Rules for what may be sent under a consent artefact. Pure functions, so each rule can be tested on its own.
 * Nothing here decides anything silently: every refusal carries a reason shown to the desk and logged.
 */

export interface ConsentTerms {
  status: 'GRANTED' | 'REVOKED' | 'EXPIRED' | 'DENIED';
  /** The records' date range the consent covers. */
  rangeFrom: Date;
  rangeTo: Date;
  /** After this moment nothing may be sent. */
  expiresAt: Date;
  hiTypes: string[];
  careContextRefs: string[];
}

export type Refusal = { code: string; message: string };

/** Whether a transfer may run now. Checked when the request arrives and again before every page. */
export function consentAllows(c: ConsentTerms, now: Date): Refusal | null {
  if (c.status === 'REVOKED') return { code: 'HIP-CONSENT-REVOKED', message: 'The consent was revoked' };
  if (c.status === 'EXPIRED' || c.expiresAt.getTime() <= now.getTime()) return { code: 'HIP-CONSENT-EXPIRED', message: 'The consent has expired' };
  if (c.status !== 'GRANTED') return { code: 'HIP-CONSENT-NOT-GRANTED', message: 'The consent is not granted' };
  return null;
}

/** The request's date range must lie inside the consent's (both ends). */
export function rangeWithin(req: { from: Date; to: Date }, consent: { rangeFrom: Date; rangeTo: Date }): boolean {
  return req.from.getTime() <= req.to.getTime() && req.from.getTime() >= consent.rangeFrom.getTime() && req.to.getTime() <= consent.rangeTo.getTime();
}

export interface Candidate { careContextRef: string; hiType: string | null; visitAt: Date }

/** The records that may go: inside the consent's care contexts and HI types, and inside the request's date range. */
export function selectForTransfer<T extends Candidate>(candidates: T[], consent: ConsentTerms, req: { from: Date; to: Date }): T[] {
  const refs = new Set(consent.careContextRefs);
  const types = new Set(consent.hiTypes);
  return candidates.filter((c) =>
    refs.has(c.careContextRef) && !!c.hiType && types.has(c.hiType) && c.visitAt.getTime() >= req.from.getTime() && c.visitAt.getTime() <= req.to.getTime());
}

// ---- where records may be pushed ----------------------------------------------------------------

const PRIVATE_V4 = [/^0\./, /^10\./, /^127\./, /^169\.254\./, /^172\.(1[6-9]|2\d|3[01])\./, /^192\.168\./, /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./, /^192\.0\.0\./, /^198\.1[89]\./, /^22[4-9]\.|^2[3-5]\d\./];
function isInternalAddress(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, '').toLowerCase();
  const kind = isIP(h);
  if (kind === 4) return PRIVATE_V4.some((r) => r.test(h));
  if (kind === 6) return h === '::1' || h === '::' || /^f[cd]/.test(h) || /^fe[89ab]/.test(h) || h.startsWith('::ffff:');
  return h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal') || !h.includes('.');
}

/**
 * The URL records are pushed to comes from outside, so it is checked before anything is sent: HTTPS only, no
 * credentials in the URL, no internal addresses, and (outside mock mode) a host on the allow-list. The gateway
 * token travels with the push, so an unlisted host would receive it.
 */
export function checkPushUrl(raw: unknown, allowedHostSuffixes: string[] | null): { ok: true; url: URL } | { ok: false; reason: string } {
  if (typeof raw !== 'string' || raw.length > 255) return { ok: false, reason: 'dataPushUrl is missing or too long' };
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: 'dataPushUrl is not a URL' };
  }
  if (url.protocol !== 'https:') return { ok: false, reason: 'dataPushUrl must use HTTPS' };
  if (url.username || url.password) return { ok: false, reason: 'dataPushUrl must not carry credentials' };
  if (isInternalAddress(url.hostname)) return { ok: false, reason: 'dataPushUrl points to an internal address' };
  if (allowedHostSuffixes) {
    const host = url.hostname.toLowerCase();
    if (!allowedHostSuffixes.some((s) => host === s || host.endsWith(`.${s}`))) return { ok: false, reason: 'dataPushUrl is not on the list of hosts records may be sent to' };
  }
  return { ok: true, url };
}
