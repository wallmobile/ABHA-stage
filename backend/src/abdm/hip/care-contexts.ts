import type { CareContextKind, CareContextLinkStatus, HiType } from '../../generated/prisma/client';

/**
 * Care contexts as ABDM defines them: a reference number our system resolves to the records of one visit, and a
 * display name a patient recognises later. One per outpatient visit, one per admission. The display carries the
 * kind of visit, its date and the facility, never a diagnosis, result or department.
 */

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "15 May 2030" on the facility's calendar. Kept in step with the SQL backfill (to_char 'DD Mon YYYY'). */
export function dayLabel(at: Date, timeZone: string): string {
  const [y, m, d] = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at).split('-');
  return `${d} ${MONTHS[Number(m) - 1]} ${y}`;
}

export function careContextDisplay(kind: CareContextKind, at: Date, timeZone: string, facilityName: string): string {
  return `${kind === 'OPD' ? 'OPD visit on' : 'Admission on'} ${dayLabel(at, timeZone)}, ${facilityName}`;
}

/** The HI type of each NRCeS document profile we generate. */
export const HI_TYPE_OF_PROFILE: Record<string, HiType> = {
  OPConsultRecord: 'OPConsultation',
  PrescriptionRecord: 'Prescription',
  DiagnosticReportRecord: 'DiagnosticReport',
  DischargeSummaryRecord: 'DischargeSummary',
};

// ---- link status ---------------------------------------------------------------------------

export type LinkEvent =
  /** We asked ABDM to link (HIP-initiated) or a patient started linking (user-initiated). */
  | 'LINK_REQUESTED'
  /** ABDM is waiting for the patient (OTP or app approval). */
  | 'AWAITING_PATIENT'
  /** ABDM confirmed the link. The only way to LINKED. */
  | 'ABDM_CONFIRMED'
  | 'ABDM_REJECTED'
  | 'EXPIRED';

const TRANSITIONS: Record<LinkEvent, Partial<Record<CareContextLinkStatus, CareContextLinkStatus>>> = {
  LINK_REQUESTED: { NOT_LINKED: 'INITIATED', FAILED: 'INITIATED', EXPIRED: 'INITIATED' },
  AWAITING_PATIENT: { INITIATED: 'PENDING_VERIFICATION' },
  ABDM_CONFIRMED: { INITIATED: 'LINKED', PENDING_VERIFICATION: 'LINKED' },
  ABDM_REJECTED: { INITIATED: 'FAILED', PENDING_VERIFICATION: 'FAILED' },
  EXPIRED: { INITIATED: 'EXPIRED', PENDING_VERIFICATION: 'EXPIRED' },
};

/**
 * The next link status, or null when the event does not apply (a late or repeated callback). Callers ignore a null
 * rather than forcing the status: callbacks can arrive twice or out of order.
 */
export function nextLinkStatus(from: CareContextLinkStatus, event: LinkEvent): CareContextLinkStatus | null {
  return TRANSITIONS[event][from] ?? null;
}

// ---- grouping for ABDM -----------------------------------------------------------------------

export interface LinkableContext { referenceNumber: string; display: string; hiTypes: HiType[] }
export interface LinkGroup { referenceNumber: string; display: string; careContexts: { referenceNumber: string; display: string }[]; hiType: HiType; count: number }

/**
 * The `patient` array of ABDM's linking and discovery messages: one entry per HI type, listing the care contexts
 * that hold records of that type. A care context without records is left out: linking it would promise records
 * that do not exist.
 */
export function groupForLinking(patient: { referenceNumber: string; display: string }, contexts: LinkableContext[]): LinkGroup[] {
  const byType = new Map<HiType, { referenceNumber: string; display: string }[]>();
  for (const c of contexts) {
    for (const t of new Set(c.hiTypes)) {
      const list = byType.get(t) ?? [];
      list.push({ referenceNumber: c.referenceNumber, display: c.display });
      byType.set(t, list);
    }
  }
  return [...byType.entries()].map(([hiType, careContexts]) => ({ ...patient, careContexts, hiType, count: careContexts.length }));
}
