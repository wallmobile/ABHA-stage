/** The permitted subset of an ABHA profile that we keep. Photos and KYC documents are deliberately dropped. */
export interface AbhaProfile {
  abhaNumber: string | null;
  abhaAddress: string | null;
  fullName: string | null;
  gender: 'MALE' | 'FEMALE' | 'OTHER' | 'UNDISCLOSED' | null;
  dateOfBirth: string | null;
  yearOfBirth: number | null;
  mobile: string | null;
  /** The mobile exactly as ABDM shows it on the profile, masked or not. For display and comparison only. */
  mobileShown: string | null;
  address: string | null;
  pincode: string | null;
  districtName: string | null;
  stateName: string | null;
  kycVerified: boolean | null;
}

const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** ABDM sends M, F, O, D, T or U. */
export function mapGender(v: unknown): AbhaProfile['gender'] {
  switch (String(v ?? '').toUpperCase()) {
    case 'M': return 'MALE';
    case 'F': return 'FEMALE';
    case 'O': case 'D': case 'T': return 'OTHER';
    case 'U': return 'UNDISCLOSED';
    default: return null;
  }
}

/** Builds a real calendar date or nothing; never rolls an impossible date forward. */
function isoDate(y: unknown, m: unknown, d: unknown): string | null {
  const iso = `${String(y)}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const parsed = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === iso ? iso : null;
}

export function dateOfBirthFrom(src: Record<string, unknown>): { dateOfBirth: string | null; yearOfBirth: number | null } {
  let dateOfBirth = isoDate(src.yearOfBirth, src.monthOfBirth, src.dayOfBirth);
  const combined = text(src.dob) ?? text(src.dateOfBirth);
  if (!dateOfBirth && combined) {
    const dmy = /^(\d{1,2})-(\d{1,2})-(\d{4})$/.exec(combined);
    const ymd = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(combined);
    if (dmy) dateOfBirth = isoDate(dmy[3], dmy[2], dmy[1]);
    else if (ymd) dateOfBirth = isoDate(ymd[1], ymd[2], ymd[3]);
  }
  const year = Number(dateOfBirth?.slice(0, 4) ?? src.yearOfBirth);
  return { dateOfBirth, yearOfBirth: Number.isInteger(year) && year > 1900 ? year : null };
}

/** Accepts the field names of the enrolment, account and ABHA-address profile responses. */
export function toProfile(src: Record<string, any>): AbhaProfile {
  const joined = [src.firstName, src.middleName, src.lastName].map(text).filter(Boolean).join(' ');
  const mobile = text(src.mobile);
  const status = text(src.kycStatus);
  return {
    abhaNumber: text(src.ABHANumber) ?? text(src.abhaNumber),
    abhaAddress: text(src.preferredAbhaAddress) ?? text(src.abhaAddress) ?? (Array.isArray(src.phrAddress) ? text(src.phrAddress[0]) : text(src.phrAddress)),
    fullName: text(src.name) ?? text(src.fullName) ?? (joined || null),
    gender: mapGender(src.gender),
    ...dateOfBirthFrom(src),
    // A masked number is for display only and must never be written into a patient record.
    mobile: mobile && !mobile.includes('*') ? mobile : null,
    mobileShown: mobile,
    address: text(src.address),
    pincode: text(src.pincode) ?? text(src.pinCode),
    districtName: text(src.districtName),
    stateName: text(src.stateName),
    kycVerified: typeof src.kycVerified === 'boolean' ? src.kycVerified : status ? /^verified$/i.test(status) : null,
  };
}

/** How sure we are that the communication mobile is the Aadhaar-linked one. */
export type MobileMatch = 'exact' | 'last-digits' | 'none';

const tenDigits = (v: string) => {
  const d = v.replace(/\D/g, '');
  return d.length >= 10 ? d.slice(-10) : null;
};

/**
 * Whether the communication mobile is the Aadhaar-linked one, so no second OTP is needed (CRT_ABHA_108/109).
 *
 * Only UIDAI and ABDM hold the full Aadhaar-linked number. Per NHA's collection, the `mobile` sent to
 * enrol/byAadhaar is linked to the ABHA when it is the Aadhaar-linked one, and otherwise needs its own OTP.
 * So the answer is read from what ABDM sends back:
 *   - the Aadhaar OTP message names the Aadhaar-linked mobile, masked to its last digits: these must match;
 *   - the mobile on the new ABHA (enrolment response and account profile) must be the entered one.
 * 'exact' when ABDM returned the full number, 'last-digits' when it was masked. Anything missing or different
 * is 'none' and the OTP is asked for: an extra OTP is harmless, a skipped one is not.
 */
export function matchAadhaarMobile(entered: string, returned: unknown[], otpMessage: string | null): MobileMatch {
  const hinted = /\*+(\d{2,})/.exec(otpMessage ?? '')?.[1];
  if (!hinted || !entered.endsWith(hinted)) return 'none';
  const values = returned.filter((v): v is string => typeof v === 'string' && /\d/.test(v));
  const full = values.filter((v) => !v.includes('*')).map(tenDigits).filter((v): v is string => !!v);
  if (full.length) return full.every((v) => v === entered) ? 'exact' : 'none';
  const shown = values.map((v) => /\d{2,}$/.exec(v)?.[0]).filter((v): v is string => !!v);
  return shown.length && shown.every((v) => entered.endsWith(v)) ? 'last-digits' : 'none';
}

/** Whether the mobile ABDM shows on a profile (full or masked) is the given ten-digit number. */
export function profileHoldsMobile(shown: string | null | undefined, mobile: string): boolean {
  if (!shown) return false;
  if (!shown.includes('*')) return tenDigits(shown) === mobile;
  const tail = /\d{2,}$/.exec(shown)?.[0];
  return !!tail && mobile.endsWith(tail);
}

export const ABHA_NUMBER = /^\d{2}-\d{4}-\d{4}-\d{4}$/;

/** Accepts 14 digits with or without dashes and returns the dashed form ABDM requires. */
export function formatAbhaNumber(input: string): string | null {
  const digits = input.replace(/[\s-]/g, '');
  return /^\d{14}$/.test(digits) ? `${digits.slice(0, 2)}-${digits.slice(2, 6)}-${digits.slice(6, 10)}-${digits.slice(10)}` : null;
}

/** Published rules: 8-18 characters including the suffix; at most one dot and one underscore, neither at the ends. */
export function addressProblem(localPart: string, suffix: string): string | null {
  const total = localPart.length + suffix.length + 1;
  if (total < 8 || total > 18) return `ABHA address must be 8 to 18 characters including @${suffix}`;
  if (!/^[a-z0-9._]+$/i.test(localPart)) return 'Use only letters, digits, a dot or an underscore';
  if (/^[._]|[._]$/.test(localPart)) return 'A dot or underscore cannot be first or last';
  if ((localPart.match(/\./g)?.length ?? 0) > 1 || (localPart.match(/_/g)?.length ?? 0) > 1) return 'At most one dot and one underscore';
  return null;
}
