import { DECLARATIONS } from './wording';

export { DECLARATIONS, OTHER_DOCUMENT, TERMS_AND_CONDITIONS } from './wording';

/** Same rule as the web desk (CRT_ABHA_104) and backend/src/abdm/aadhaar.ts. */
export const AADHAAR_INVALID_MESSAGE = 'Aadhaar Number is not valid';
export const isValidAadhaar = (value: string): boolean => /^\d{12}$/.test(value);
export const aadhaarError = (value: string): string | undefined => (value && !isValidAadhaar(value) ? AADHAAR_INVALID_MESSAGE : undefined);

export type ConsentKey = 'termsAccepted' | (typeof DECLARATIONS)[number][0] | 'workerConfirmed' | 'beneficiaryConfirmed';
export type ConsentState = Record<ConsentKey, boolean>;

export const EMPTY_CONSENT: ConsentState = {
  termsAccepted: false,
  aadhaarSharing: false,
  recordLinking: false,
  recordSharing: false,
  anonymisedUse: false,
  workerConfirmed: false,
  beneficiaryConfirmed: false,
};

/** The terms, every declaration and both confirmations are required before an Aadhaar number is sent. */
export const allAccepted = (c: ConsentState): boolean => (Object.keys(EMPTY_CONSENT) as ConsentKey[]).every((k) => c[k] === true);

export const workerConfirmation = (workerName: string): string =>
  `I, ${workerName}, confirm that I have duly informed and explained the beneficiary of the contents of consent for aforementioned purposes.`;
export const beneficiaryConfirmation = (beneficiaryName: string): string =>
  `I, ${beneficiaryName || 'the beneficiary'}, have been explained about the consent as stated above and hereby provide my consent for the aforementioned purposes.`;

/** Body of POST /api/v1/abdm/enrol/otp. The Aadhaar number goes only in this request and is not stored on the device. */
export function buildEnrolRequest(args: { facilityId: string; aadhaar: string; consent: ConsentState; beneficiaryName?: string }) {
  return {
    facilityId: args.facilityId,
    aadhaar: args.aadhaar,
    consent: { ...args.consent, beneficiaryName: args.beneficiaryName?.trim() || undefined },
  };
}

export interface EnrolStarted {
  id: string;
  status: string;
  message: string | null;
  simulated?: boolean;
  expiresAt?: string | null;
}
