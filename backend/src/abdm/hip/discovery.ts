/**
 * Matching a patient from ABDM's discovery request (NHA M2 test pack, USER_INIT_LINK_603/606): search on the verified
 * mobile number, then narrow by name, gender, and a year of birth within five years either side. Pure functions.
 */

export interface DiscoveryQuery { mobile: string | null; name: string; gender: string | null; yearOfBirth: number | null }
export interface Candidate { id: string; fullName: string; gender: string; dateOfBirth: Date }

/** The last 10 digits of an Indian mobile number in any of the forms seen (+91-..., 91..., 0...). */
export function mobile10(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const digits = v.replace(/\D/g, '');
  return digits.length >= 10 ? digits.slice(-10) : null;
}

const ABDM_GENDER: Record<string, string> = { M: 'MALE', F: 'FEMALE', O: 'OTHER', U: 'UNDISCLOSED', T: 'OTHER' };
export const genderOf = (v: unknown) => (typeof v === 'string' ? (ABDM_GENDER[v.trim().toUpperCase()] ?? null) : null);

const norm = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^a-z\s]/g, ' ').split(/\s+/).filter(Boolean);
const bigrams = (s: string) => {
  const out: string[] = [];
  for (let i = 0; i < s.length - 1; i++) out.push(s.slice(i, i + 2));
  return out;
};
/** Dice similarity of letter pairs, 0..1, ignoring spaces, case and punctuation. */
export function nameSimilarity(a: string, b: string): number {
  const x = bigrams(norm(a).join(''));
  const y = bigrams(norm(b).join(''));
  if (!x.length || !y.length) return 0;
  const pool = [...y];
  let hits = 0;
  for (const g of x) {
    const i = pool.indexOf(g);
    if (i >= 0) { hits++; pool.splice(i, 1); }
  }
  return (2 * hits) / (x.length + y.length);
}

/**
 * Names match when the first names agree, or the whole names are close (spelling, initials, order).
 * Kept strict on purpose: a wrong match would hand one person's records to another.
 */
export function namesMatch(a: string, b: string): boolean {
  const [fa] = norm(a);
  const [fb] = norm(b);
  if (!fa || !fb) return false;
  return fa === fb || nameSimilarity(a, b) >= 0.7;
}

export function matchCandidates(q: DiscoveryQuery, candidates: Candidate[]): Candidate[] {
  return candidates.filter((c) =>
    namesMatch(q.name, c.fullName) &&
    (!q.gender || c.gender === q.gender) &&
    (!q.yearOfBirth || Math.abs(c.dateOfBirth.getUTCFullYear() - q.yearOfBirth) <= 5));
}
