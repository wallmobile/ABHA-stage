import type { Prisma } from '../generated/prisma/client';
import { normalizeName } from './uhid';

/** What a new registration or an ABHA profile says about the person, as far as it is known. */
export interface MatchInput {
  fullName?: string | null;
  /** YYYY-MM-DD, or a Date at UTC midnight. */
  dateOfBirth?: string | Date | null;
  phone?: string | null;
  gender?: 'MALE' | 'FEMALE' | 'OTHER' | 'UNDISCLOSED' | null;
}

/**
 * CRT_ABHA_116, the returning patient: the one rule every registration path uses to find an existing record.
 * A record is a match when two of name, date of birth and mobile agree AND the gender does not differ.
 * A known gender (MALE, FEMALE, OTHER) is a critical field: a record of another gender is never offered, so a
 * new beneficiary id is made instead. UNDISCLOSED or missing is not known, and narrows nothing.
 * Mobile numbers are compared on their last 10 digits, so +91 and a bare number agree.
 */
export function patientMatchWhere(m: MatchInput): Prisma.PatientWhereInput[] {
  const name = m.fullName?.trim() ? normalizeName(m.fullName) : null;
  const dob = !m.dateOfBirth ? null : m.dateOfBirth instanceof Date ? m.dateOfBirth : new Date(`${m.dateOfBirth}T00:00:00Z`);
  const digits = m.phone?.replace(/\D/g, '') ?? '';
  const phone = digits ? { endsWith: digits.slice(-10) } : null;
  const gender = m.gender && m.gender !== 'UNDISCLOSED' ? { gender: m.gender } : {};

  const or: Prisma.PatientWhereInput[] = [];
  if (name && dob) or.push({ fullNameNormalized: name, dateOfBirth: dob, ...gender });
  if (name && phone) or.push({ fullNameNormalized: name, phone, ...gender });
  if (dob && phone) or.push({ dateOfBirth: dob, phone, ...gender });
  return or;
}
