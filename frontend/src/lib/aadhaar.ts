/**
 * The one Aadhaar number rule on screen (CRT_ABHA_104). Keep in step with backend/src/abdm/aadhaar.ts.
 * The text is the one the case quotes, so it is shown as written.
 */
export const AADHAAR_INVALID_MESSAGE = 'Aadhaar Number is not valid';

export const isValidAadhaar = (value: string): boolean => /^\d{12}$/.test(value);

/** An error as soon as something invalid is typed (short, long, letters or symbols); nothing for an empty or valid field. */
export const aadhaarError = (value: string): string | undefined =>
  value && !isValidAadhaar(value) ? AADHAAR_INVALID_MESSAGE : undefined;

/** Shows only the last four digits, the way the ABHA screens mask a number: XXXX XXXX 1234. */
export const maskAadhaar = (value: string): string => {
  const digits = value.replace(/\D/g, '').slice(0, 12);
  const masked = digits.slice(0, -4).replace(/\d/g, 'X') + digits.slice(-4);
  return digits.length <= 4 ? digits.replace(/\d/g, 'X') : masked.replace(/(.{4})(?=.)/g, '$1 ');
};
