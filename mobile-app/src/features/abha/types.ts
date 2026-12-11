export interface AbhaProfile {
  abhaNumber: string | null;
  abhaAddress: string | null;
  fullName: string | null;
  gender: string | null;
  dateOfBirth: string | null;
  yearOfBirth: number | null;
  mobile: string | null;
  address: string | null;
  pincode: string | null;
  districtName: string | null;
  stateName: string | null;
  kycVerified: boolean | null;
}

/** What the backend returns for an ABHA creation or login session (see backend/src/abdm/abha.service.ts, view()). */
export interface AbhaSession {
  id: string;
  purpose: 'ENROL' | 'VERIFY';
  method: string;
  status: 'PENDING' | 'VERIFIED' | 'FAILED' | 'EXPIRED';
  simulated: boolean;
  message: string | null;
  transactionReference: string | null;
  resendAvailableAt: string;
  resendsLeft: number;
  isNew: boolean | null;
  /** The communication mobile could not be matched with the Aadhaar one, so it needs its own OTP. */
  mobileVerificationRequired: boolean;
  pendingMobile: string | null;
  profile: AbhaProfile | null;
}

export interface OtpSent {
  message: string;
  resendsLeft: number;
  resendAvailableAt: string;
}

export interface AddressSuggestions {
  suffix: string;
  suggestions: string[];
}
