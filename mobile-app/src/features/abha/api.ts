import { apiFetch } from '../../api/client';
import { buildEnrolRequest, type ConsentState } from './consent';
import type { AbhaSession, AddressSuggestions, OtpSent } from './types';

/**
 * The calls that create an ABHA through Aadhaar OTP. They go to our own backend, never to ABDM directly;
 * the ABDM call behind each one is noted on it (the full list is backend/src/abdm/api/abha-create.api.ts).
 */
const base = '/api/v1/abdm';
const post = <T>(path: string, body: unknown) => apiFetch<T>(`${base}${path}`, { method: 'POST', body });

export const abhaApi = {
  /** The session as it stands, to refresh an expired or failed one. */
  session: (id: string) => apiFetch<AbhaSession>(`${base}/sessions/${id}`),

  /** 1. enrollment/request/otp: sends the Aadhaar OTP. */
  start: (args: { facilityId: string; aadhaar: string; consent: ConsentState; beneficiaryName?: string }) =>
    post<AbhaSession>('/enrol/otp', buildEnrolRequest(args)),

  /** 1. again: resend the Aadhaar OTP on the same transaction. */
  resend: (id: string, aadhaar: string) => post<AbhaSession>(`/enrol/${id}/resend`, { aadhaar }),

  /** 2. enrol/byAadhaar: verifies the OTP and creates the ABHA. */
  verifyOtp: (id: string, otp: string, mobile: string) => post<AbhaSession>(`/enrol/${id}/verify`, { otp, mobile }),

  /** 3. enrollment/request/otp (mobile-verify): OTP to a communication mobile that is not the Aadhaar one. */
  sendMobileOtp: (id: string, mobile: string) => post<OtpSent>(`/enrol/${id}/mobile/otp`, { mobile }),

  /** 4. auth/byAbdm: verifies that mobile OTP. */
  verifyMobileOtp: (id: string, mobile: string, otp: string) => post<AbhaSession>(`/enrol/${id}/mobile/verify`, { mobile, otp }),

  /** 5. enrol/suggestion: available ABHA addresses. */
  suggestions: (id: string) => apiFetch<AddressSuggestions>(`${base}/enrol/${id}/address-suggestions`),

  /** 6. enrol/abha-address: creates the chosen ABHA address. */
  createAddress: (id: string, abhaAddress: string) => post<AbhaSession>(`/enrol/${id}/address`, { abhaAddress }),
};
