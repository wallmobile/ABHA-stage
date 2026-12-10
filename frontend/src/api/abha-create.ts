/**
 * Every API the browser calls to create an ABHA through Aadhaar OTP (CRT_ABHA_101).
 *
 * These go to our own backend through the same-origin BFF proxy, never to ABDM directly. The ABDM
 * endpoint each one ends up calling is noted on it; the full list is backend/src/abdm/api/abha-create.api.ts.
 */
import { AADHAAR_INVALID_MESSAGE, isValidAadhaar } from '@/lib/aadhaar';
import { ApiError, apiRequest } from '@/lib/client-api';
import type { AbhaSession } from '@/features/abha/types';

export interface AbhaConsent {
  termsAccepted: boolean;
  aadhaarSharing: boolean;
  recordLinking: boolean;
  recordSharing: boolean;
  anonymisedUse: boolean;
  workerConfirmed: boolean;
  beneficiaryConfirmed: boolean;
  beneficiaryName?: string;
}

export interface ImageResponse {
  contentType: string;
  base64: string;
}

export interface FaceStatus {
  status: 'PENDING' | 'VERIFIED' | 'FAILED' | 'COMPLETE';
  message: string | null;
  /** The PID error code of a failed face authentication, when ABDM gives one. */
  errorCode: string | null;
}

export interface OtpSent {
  message: string;
  resendsLeft: number;
  resendAvailableAt: string;
}

/** CRT_ABHA_104: an invalid Aadhaar number never leaves the browser, whoever calls. */
function requireAadhaar(aadhaar: string) {
  if (!isValidAadhaar(aadhaar)) throw new ApiError(400, AADHAAR_INVALID_MESSAGE, [AADHAAR_INVALID_MESSAGE]);
}

export const abhaCreateApi = {
  /** 1. ABDM POST /abha/api/v3/enrollment/request/otp (scope abha-enrol): sends the Aadhaar OTP. */
  startWithAadhaar: async (body: { facilityId: string; aadhaar: string; consent: AbhaConsent }) => {
    requireAadhaar(body.aadhaar);
    return apiRequest<AbhaSession>('abdm/enrol/otp', { method: 'POST', body });
  },

  /** 1. again: resend the Aadhaar OTP on the same transaction. */
  resendAadhaarOtp: async (sessionId: string, aadhaar: string) => {
    requireAadhaar(aadhaar);
    return apiRequest<AbhaSession>(`abdm/enrol/${sessionId}/resend`, { method: 'POST', body: { aadhaar } });
  },

  /**
   * Face authentication route, step 1. ABDM POST /abha/api/v3/enrollment/enrol/auth/init: a transaction shown as a QR code.
   * The Aadhaar number is checked first (CRT_ABHA_102_FA); no QR code for an invalid one.
   */
  startWithFace: async (body: { facilityId: string; aadhaar: string; consent: AbhaConsent }) => {
    requireAadhaar(body.aadhaar);
    return apiRequest<AbhaSession>('abdm/enrol/face', { method: 'POST', body });
  },

  /** Face authentication route, step 2. ABDM POST /abha/api/v3/enrollment/enrol/capturePID: polled every 5 seconds. */
  faceStatus: (sessionId: string) => apiRequest<FaceStatus>(`abdm/enrol/${sessionId}/face/status`),

  /** Face authentication route, step 3. ABDM POST /abha/api/v3/enrollment/enrol/byAadhaar (face_auth): creates the ABHA. */
  completeFace: async (sessionId: string, aadhaar: string, mobile: string) => {
    requireAadhaar(aadhaar);
    return apiRequest<AbhaSession>(`abdm/enrol/${sessionId}/face/complete`, { method: 'POST', body: { aadhaar, mobile } });
  },

  /** 2. ABDM POST /abha/api/v3/enrollment/enrol/byAadhaar: verifies the OTP and creates the ABHA. */
  verifyAadhaarOtp: (sessionId: string, otp: string, mobile: string) =>
    apiRequest<AbhaSession>(`abdm/enrol/${sessionId}/verify`, { method: 'POST', body: { otp, mobile } }),

  /** 1. ABDM POST .../enrollment/request/otp (scope mobile-verify): OTP to a communication mobile that is not the Aadhaar one. */
  sendMobileOtp: (sessionId: string, mobile: string) =>
    apiRequest<OtpSent>(`abdm/enrol/${sessionId}/mobile/otp`, { method: 'POST', body: { mobile } }),

  /** 3. ABDM POST /abha/api/v3/enrollment/auth/byAbdm: verifies that communication mobile OTP. */
  verifyMobileOtp: (sessionId: string, mobile: string, otp: string) =>
    apiRequest<AbhaSession>(`abdm/enrol/${sessionId}/mobile/verify`, { method: 'POST', body: { mobile, otp } }),

  /** 4. ABDM GET /abha/api/v3/enrollment/enrol/suggestion: at least three available ABHA addresses. */
  addressSuggestions: (sessionId: string) =>
    apiRequest<{ suffix: string; suggestions: string[] }>(`abdm/enrol/${sessionId}/address-suggestions`),

  /** 5. ABDM POST /abha/api/v3/enrollment/enrol/abha-address: creates the chosen ABHA address. */
  createAddress: (sessionId: string, abhaAddress: string) =>
    apiRequest<AbhaSession>(`abdm/enrol/${sessionId}/address`, { method: 'POST', body: { abhaAddress } }),

  /** 6. ABDM GET /abha/api/v3/profile/account: the session carries the profile once enrolment is done. */
  session: (sessionId: string) => apiRequest<AbhaSession>(`abdm/sessions/${sessionId}`),

  /** 7. ABDM GET /abha/api/v3/profile/account/abha-card: the card image as ABDM returned it. */
  card: (sessionId: string) => apiRequest<ImageResponse>(`abdm/sessions/${sessionId}/card`),
};
