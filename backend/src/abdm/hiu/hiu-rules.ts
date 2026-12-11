import { createHash } from 'node:crypto';
import { decrypt } from '../hip/fidelius';

/**
 * Rules for ABDM Milestone 3 (we are the HIU: we ask for records another provider holds).
 * Pure functions, so each rule can be tested alone. Nothing here talks to ABDM or the database.
 */

export const HI_TYPES = [
  'DiagnosticReport', 'Prescription', 'DischargeSummary', 'OPConsultation', 'ImmunizationRecord', 'HealthDocumentRecord', 'WellnessRecord', 'Invoice',
] as const;
export const ACCESS_MODES = ['VIEW', 'STORE', 'STREAM', 'QUERY'] as const;
/** Consent purposes, as published (code and its text). */
export const PURPOSES: Record<string, string> = {
  CAREMGT: 'Care Management', BTG: 'Break the Glass', PUBHLTH: 'Public Health', HPAYMT: 'Healthcare Payment', DSRCH: 'Disease Specific Healthcare Research', PATRQT: 'Self Requested',
};
const PURPOSE_REF = 'http://terminology.hl7.org/ValueSet/v3-PurposeOfUse';
const ONE_DAY = 24 * 3600_000;

export interface ConsentRequestInput {
  purposeCode: string;
  hiTypes: string[];
  rangeFrom: Date;
  rangeTo: Date;
  dataEraseAt: Date;
  accessMode: string;
  hipId?: string;
}

export type Checked<T> = { ok: true; value: T } | { ok: false; reason: string };

/** What a desk may ask for. Every refusal carries the reason that is shown. */
export function checkConsentRequest(i: ConsentRequestInput, now: Date): Checked<ConsentRequestInput> {
  if (!PURPOSES[i.purposeCode]) return { ok: false, reason: 'Choose a purpose from the list' };
  if (!i.hiTypes.length) return { ok: false, reason: 'Choose at least one type of record' };
  const bad = i.hiTypes.find((t) => !(HI_TYPES as readonly string[]).includes(t));
  if (bad) return { ok: false, reason: `Unknown record type: ${bad}` };
  if (new Set(i.hiTypes).size !== i.hiTypes.length) return { ok: false, reason: 'A record type is listed twice' };
  if (!(ACCESS_MODES as readonly string[]).includes(i.accessMode)) return { ok: false, reason: 'Unknown access mode' };
  if ([i.rangeFrom, i.rangeTo, i.dataEraseAt].some((d) => Number.isNaN(d.getTime()))) return { ok: false, reason: 'A date is not valid' };
  if (i.rangeFrom.getTime() > i.rangeTo.getTime()) return { ok: false, reason: 'The records start date is after the end date' };
  if (i.rangeTo.getTime() > now.getTime() + ONE_DAY) return { ok: false, reason: 'The records end date cannot be in the future' };
  if (i.dataEraseAt.getTime() <= now.getTime()) return { ok: false, reason: 'The consent end date must be in the future' };
  return { ok: true, value: i };
}

export interface InitInput extends ConsentRequestInput {
  abhaAddress: string;
  hiuId: string;
  hiuName: string;
  requesterName: string;
  requesterId: string;
}

/** Body of POST /api/hiecm/consent/v3/request/init. Dates are UTC with milliseconds and Z, as ABDM requires. */
export function consentInitBody(i: InitInput) {
  return {
    consent: {
      purpose: { text: PURPOSES[i.purposeCode], code: i.purposeCode, refUri: PURPOSE_REF },
      patient: { id: i.abhaAddress },
      ...(i.hipId ? { hip: { id: i.hipId } } : {}),
      hiu: { id: i.hiuId, name: i.hiuName },
      requester: { name: i.requesterName, identifier: { type: 'REGNO', value: i.requesterId, system: 'https://www.mciindia.org' } },
      hiTypes: i.hiTypes,
      permission: {
        accessMode: i.accessMode,
        dateRange: { from: i.rangeFrom.toISOString(), to: i.rangeTo.toISOString() },
        dataEraseAt: i.dataEraseAt.toISOString(),
        // One request for the records in the range; ABDM requires a frequency, so the smallest legal one is sent.
        frequency: { unit: 'HOUR', value: 1, repeats: 0 },
      },
    },
  };
}

// ---- status changes ------------------------------------------------------------------------------

export type RequestStatus = 'SENT' | 'REQUESTED' | 'GRANTED' | 'DENIED' | 'EXPIRED' | 'REVOKED' | 'FAILED';

/**
 * Callbacks can arrive late, twice or out of order. A request moves forward only: from SENT or REQUESTED to any
 * outcome, from GRANTED to REVOKED or EXPIRED, and never out of DENIED, EXPIRED, REVOKED or FAILED.
 */
export function canMove(from: RequestStatus, to: RequestStatus): boolean {
  if (from === to) return false;
  if (from === 'SENT') return true;
  if (from === 'REQUESTED') return to !== 'SENT';
  if (from === 'GRANTED') return to === 'REVOKED' || to === 'EXPIRED';
  return false;
}

// ---- the artefact ABDM sends back ----------------------------------------------------------------

export interface ArtefactTerms {
  status: 'GRANTED' | 'REVOKED' | 'EXPIRED' | 'DENIED';
  hipId: string | null;
  hipName: string | null;
  hiTypes: string[];
  rangeFrom: Date;
  rangeTo: Date;
  expiresAt: Date;
}

const asDate = (v: unknown) => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? new Date(v) : null);

/**
 * Reads the artefact from the on-fetch callback and checks it is the one we asked for: it names us as the
 * HIU, the patient we asked about, and nothing wider than we asked for.
 */
export function readArtefact(
  consent: any,
  expected: { artefactId: string; hiuId: string; abhaAddress: string; hiTypes: string[] },
): Checked<ArtefactTerms> {
  const d = consent?.consentDetail;
  const status = String(consent?.status ?? '').toUpperCase();
  if (!d || typeof d !== 'object') return { ok: false, reason: 'The consent detail is missing' };
  if (!['GRANTED', 'REVOKED', 'EXPIRED', 'DENIED'].includes(status)) return { ok: false, reason: 'The consent status is not one we know' };
  if (d.consentId !== expected.artefactId) return { ok: false, reason: 'The consent id does not match the one requested' };
  if (d.hiu?.id !== expected.hiuId) return { ok: false, reason: 'The consent names a different HIU' };
  if (String(d.patient?.id ?? '').toLowerCase() !== expected.abhaAddress.toLowerCase()) return { ok: false, reason: 'The consent is for a different patient' };
  const hiTypes: string[] = Array.isArray(d.hiTypes) ? d.hiTypes.map(String) : [];
  if (hiTypes.some((t) => !expected.hiTypes.includes(t))) return { ok: false, reason: 'The consent covers record types we did not ask for' };
  const from = asDate(d.permission?.dateRange?.from);
  const to = asDate(d.permission?.dateRange?.to);
  const expiresAt = asDate(d.permission?.dataEraseAt ?? d.dataEraseAt);
  if (!from || !to || !expiresAt) return { ok: false, reason: 'The consent has no valid date range' };
  return { ok: true, value: { status: status as ArtefactTerms['status'], hipId: d.hip?.id ?? null, hipName: d.hip?.name ?? null, hiTypes, rangeFrom: from, rangeTo: to, expiresAt } };
}

/** May records be requested under this artefact now, and for this range? Checked again before every request. */
export function transferAllowed(a: { status: string; rangeFrom: Date | null; rangeTo: Date | null; expiresAt: Date | null }, req: { from: Date; to: Date }, now: Date): string | null {
  if (a.status === 'REVOKED') return 'The patient revoked this consent';
  if (a.status === 'EXPIRED' || (a.expiresAt && a.expiresAt.getTime() <= now.getTime())) return 'This consent has expired';
  if (a.status !== 'GRANTED' || !a.rangeFrom || !a.rangeTo) return 'This consent is not granted yet';
  if (req.from.getTime() > req.to.getTime()) return 'The start date is after the end date';
  if (req.from.getTime() < a.rangeFrom.getTime() || req.to.getTime() > a.rangeTo.getTime()) return 'The dates are outside what the patient agreed to';
  return null;
}

// ---- data push -----------------------------------------------------------------------------------

/** Where a HIP posts the records. The secret part is the only thing that authorises a push for one request. */
export const dataPushUrl = (base: string, token: string) => `${base.replace(/\/+$/, '')}/api/v1/hiu/data-push/${token}`;

export interface PageEntry { content: string; media?: string; checksum?: string; careContextReference: string }
export type PageResult = { ok: true; content: string; media: string; careContextReference: string } | { ok: false; careContextReference: string; reason: string };

/**
 * Decrypts one entry with our one-time key and the HIP's key material, then checks its MD5 and that it is a
 * FHIR bundle. A record that fails any step is refused whole; nothing is guessed or repaired.
 */
export function readEntry(entry: PageEntry, own: { privateKey: string; nonce: string }, peer: { publicKey: string; nonce: string }): PageResult {
  const ref = String(entry?.careContextReference ?? '');
  if (!ref || typeof entry?.content !== 'string') return { ok: false, careContextReference: ref, reason: 'The entry has no content or care context' };
  let text: string;
  try {
    text = decrypt(entry.content, own, peer).toString('utf8');
  } catch {
    return { ok: false, careContextReference: ref, reason: 'The record could not be decrypted' };
  }
  if (entry.checksum && createHash('md5').update(text).digest('hex').toLowerCase() !== String(entry.checksum).toLowerCase()) {
    return { ok: false, careContextReference: ref, reason: 'The record does not match its checksum' };
  }
  try {
    const json = JSON.parse(text);
    if (json?.resourceType !== 'Bundle') return { ok: false, careContextReference: ref, reason: 'The record is not a FHIR bundle' };
  } catch {
    return { ok: false, careContextReference: ref, reason: 'The record is not valid JSON' };
  }
  return { ok: true, content: text, media: entry.media ?? 'application/fhir+json', careContextReference: ref };
}

const COMPOSITION_TYPE: Record<string, string> = {
  '371530004': 'OPConsultation', '373942005': 'DischargeSummary', '440545006': 'Prescription', '721981007': 'DiagnosticReport', '4241000179101': 'DiagnosticReport',
};
/** The HI type of a received bundle, from its Composition's SNOMED code; null when it cannot be told. */
export function hiTypeOf(bundleJson: string): string | null {
  try {
    const comp = (JSON.parse(bundleJson).entry ?? []).map((e: any) => e.resource).find((r: any) => r?.resourceType === 'Composition');
    const code = comp?.type?.coding?.find((c: any) => COMPOSITION_TYPE[c.code])?.code;
    return code ? COMPOSITION_TYPE[code]! : null;
  } catch {
    return null;
  }
}
