import {
  aadhaarError,
  allAccepted,
  buildEnrolRequest,
  DECLARATIONS,
  EMPTY_CONSENT,
  isValidAadhaar,
  OTHER_DOCUMENT,
  TERMS_AND_CONDITIONS,
  type ConsentState,
} from '../features/abha/consent';

// Node built-ins: the app tsconfig has no node types, and jest runs this file under node.
declare const require: (id: string) => any;
declare const __dirname: string;
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const everything: ConsentState = { ...EMPTY_CONSENT, termsAccepted: true, aadhaarSharing: true, recordLinking: true, recordSharing: true, anonymisedUse: true, workerConfirmed: true, beneficiaryConfirmed: true };

describe('ABHA consent (CRT_ABHA_102)', () => {
  it('starts with nothing accepted, so nothing can be sent', () => {
    expect(allAccepted(EMPTY_CONSENT)).toBe(false);
  });

  it('needs the terms, every declaration and both confirmations', () => {
    expect(allAccepted(everything)).toBe(true);
    for (const key of Object.keys(everything) as (keyof ConsentState)[]) {
      expect(allAccepted({ ...everything, [key]: false })).toBe(false);
    }
  });

  it('shows the terms as NHA wrote them', () => {
    expect(TERMS_AND_CONDITIONS.startsWith('I, hereby declare that I am voluntarily sharing my Aadhaar number')).toBe(true);
    expect(TERMS_AND_CONDITIONS.endsWith('as per provisions of Aadhaar Act and Regulations.')).toBe(true);
    expect(TERMS_AND_CONDITIONS).toContain('I reserve the right to revoke the given consent at any point of time');
    expect(DECLARATIONS).toHaveLength(4);
  });

  // The web desk is the reference copy. Skipped only where the web sources are not checked out beside the app.
  const webFile = join(__dirname, '../../../frontend/src/features/abha/consent.tsx');
  let web: string | null = null;
  try {
    web = readFileSync(webFile, 'utf8');
  } catch {
    web = null;
  }
  (web ? it : it.skip)('is word for word the same as the web desk', () => {
    const terms = /export const TERMS_AND_CONDITIONS = '((?:[^'\\]|\\.)*)';/.exec(web!)![1];
    const other = /const OTHER_DOCUMENT = '((?:[^'\\]|\\.)*)';/.exec(web!)![1];
    expect(TERMS_AND_CONDITIONS).toBe(terms);
    expect(OTHER_DOCUMENT).toBe(other);
    for (const [key, text] of DECLARATIONS) expect(web!).toContain(`['${key}', '${text}']`);
  });

  it('applies the one Aadhaar rule', () => {
    expect(isValidAadhaar('234567890124')).toBe(true);
    for (const bad of ['123', '2345678901245', '23456789012a', '']) expect(isValidAadhaar(bad)).toBe(false);
    expect(aadhaarError('123')).toBe('Aadhaar Number is not valid');
    expect(aadhaarError('')).toBeUndefined();
    expect(aadhaarError('234567890124')).toBeUndefined();
  });

  it('builds the enrol request with the consent block and no blank name', () => {
    const req = buildEnrolRequest({ facilityId: 'f1', aadhaar: '234567890124', consent: everything, beneficiaryName: '  ' });
    expect(req.consent.beneficiaryName).toBeUndefined();
    expect(req.consent.termsAccepted).toBe(true);
    expect(buildEnrolRequest({ facilityId: 'f1', aadhaar: '234567890124', consent: everything, beneficiaryName: ' Asha ' }).consent.beneficiaryName).toBe('Asha');
  });
});
