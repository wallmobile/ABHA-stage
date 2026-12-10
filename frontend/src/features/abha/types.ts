export interface AbhaProfile {
  abhaNumber: string | null;
  abhaAddress: string | null;
  fullName: string | null;
  gender: 'MALE' | 'FEMALE' | 'OTHER' | 'UNDISCLOSED' | null;
  dateOfBirth: string | null;
  yearOfBirth: number | null;
  mobile: string | null;
  /** As ABDM shows it, possibly masked. */
  mobileShown?: string | null;
  address: string | null;
  pincode: string | null;
  districtName: string | null;
  stateName: string | null;
  kycVerified: boolean | null;
}

export interface PatientRef {
  id: string;
  uhid: string;
  fullName: string;
}

export interface AbhaSession {
  id: string;
  purpose: 'ENROL' | 'VERIFY';
  method: string;
  status: 'PENDING' | 'VERIFIED' | 'FAILED' | 'EXPIRED';
  simulated: boolean;
  message: string | null;
  transactionReference: string | null;
  verifiedAt: string | null;
  resendAvailableAt: string;
  resendsLeft: number;
  isNew: boolean | null;
  patientId: string | null;
  mobileVerificationRequired: boolean;
  /** The ABHA login token allows changing the mobile on the ABHA. */
  canUpdateMobile: boolean;
  pendingMobile: string | null;
  profile: AbhaProfile | null;
  existingPatient: (PatientRef & { gender: string; dateOfBirth: string; phone: string; address: string | null }) | null;
  /** Accounts found for a mobile number; set only while one is being chosen or verified. */
  choices: { index: number; abhaNumberMasked: string; name: string; gender: string | null; kycVerified: boolean }[] | null;
  chosenIndex: number | null;
  /** A mobile number login whose OTP was right: the person now picks which ABHA to open. */
  accountSelection?: boolean;
  /** Face authentication creation: what the QR code on the screen carries. */
  faceAuthQrUrl?: string | null;
  candidates: PatientRef[];
}

export interface PatientAbha {
  linked: boolean;
  status: 'VERIFIED' | 'SELF_SHARED' | null;
  simulated: boolean;
  abhaNumber: string | null;
  verifiedAt: string | null;
  transactionReference: string | null;
  addresses: { abhaAddress: string; preferred: boolean; verified: boolean; linkedAt: string; unlinkedAt: string | null }[];
}
