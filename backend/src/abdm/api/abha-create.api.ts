/**
 * Every ABDM API used to create an ABHA through Aadhaar OTP (CRT_ABHA_101).
 *
 * This file is the single list of those endpoints. `AbdmClient` builds its calls from it, so a path is
 * written once, here. Paths are relative to the ABHA base URL (`AbdmSettings.abhaUrl`).
 * Sandbox documentation: /sandbox/v3/new-documentation/swagger
 */

export interface AbdmEndpoint {
  /** Name used in the ABDM log (AbdmLog.operation). */
  readonly operation: string;
  readonly method: 'GET' | 'POST';
  readonly path: string;
  readonly purpose: string;
  /** Headers the call needs besides REQUEST-ID, TIMESTAMP and the gateway Authorization bearer. */
  readonly extraHeaders?: readonly string[];
}

const BASE = '/abha/api/v3';

export const ABHA_CREATE_API = {
  /** 1. Send the Aadhaar OTP (scope abha-enrol). Also used to send the OTP for a different communication mobile. */
  requestOtp: {
    operation: 'enrol.request-otp',
    method: 'POST',
    path: `${BASE}/enrollment/request/otp`,
    purpose: 'Send an OTP: to the Aadhaar-linked mobile, or to the communication mobile (scope mobile-verify)',
  },
  /** 2. Verify the Aadhaar OTP and create the ABHA. 200 with isNew=false when the Aadhaar already holds one. */
  enrolByAadhaar: {
    operation: 'enrol.by-aadhaar',
    method: 'POST',
    path: `${BASE}/enrollment/enrol/byAadhaar`,
    purpose: 'Verify the Aadhaar OTP and create the ABHA',
    extraHeaders: ['BENEFIT_NAME (optional)'],
  },
  /** 3. Verify the OTP sent to a communication mobile that is not the Aadhaar-linked one. */
  authByAbdm: {
    operation: 'enrol.mobile-verify',
    method: 'POST',
    path: `${BASE}/enrollment/auth/byAbdm`,
    purpose: 'Verify the communication mobile OTP',
  },
  /** 4. At least three available ABHA address suggestions for the enrolment transaction. */
  addressSuggestions: {
    operation: 'address.suggestions',
    method: 'GET',
    path: `${BASE}/enrollment/enrol/suggestion`,
    purpose: 'Suggest ABHA addresses',
    extraHeaders: ['TRANSACTION_ID'],
  },
  /** 5. Create the chosen ABHA address (preferred). */
  createAddress: {
    operation: 'address.create',
    method: 'POST',
    path: `${BASE}/enrollment/enrol/abha-address`,
    purpose: 'Create the ABHA address',
  },
  /** 6. The ABHA profile (ABHA number, address, demographics). Sent with the user's X-token. */
  profile: {
    operation: 'profile.get',
    method: 'GET',
    path: `${BASE}/profile/account`,
    purpose: 'Get the ABHA profile',
    extraHeaders: ['X-token'],
  },
  /** 7. The ABHA card image (PNG). Sent with the user's X-token; the details must be KYC verified. */
  card: {
    operation: 'card.get',
    method: 'GET',
    path: `${BASE}/profile/account/abha-card`,
    purpose: 'Get the ABHA card image',
    extraHeaders: ['X-token'],
  },
} as const satisfies Record<string, AbdmEndpoint>;

/** The order a creation journey calls them in. */
export const ABHA_CREATE_FLOW: readonly (keyof typeof ABHA_CREATE_API)[] = [
  'requestOtp',
  'enrolByAadhaar',
  'requestOtp', // only when the communication mobile differs from the Aadhaar-linked one
  'authByAbdm', // likewise
  'addressSuggestions',
  'createAddress',
  'profile',
  'card',
];

/** Fixed values the create-by-Aadhaar calls carry. */
export const ABHA_ENROL_SCOPE = ['abha-enrol'] as const;
export const ABHA_ENROL_MOBILE_SCOPE = ['abha-enrol', 'mobile-verify'] as const;
export const ABHA_ENROL_CONSENT = { code: 'abha-enrollment', version: '1.4' } as const;
