/** The one Aadhaar number rule (CRT_ABHA_104): exactly 12 digits. The message is the text the case quotes. */
export const AADHAAR_PATTERN = /^\d{12}$/;
export const AADHAAR_INVALID_MESSAGE = 'Aadhaar Number is not valid';
export const isValidAadhaar = (value: string | undefined | null): value is string => AADHAAR_PATTERN.test(value ?? '');
