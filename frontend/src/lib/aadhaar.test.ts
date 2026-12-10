import { describe, expect, it } from 'vitest';
import { AADHAAR_INVALID_MESSAGE, aadhaarError, isValidAadhaar, maskAadhaar } from './aadhaar';

describe('Aadhaar number (CRT_ABHA_104)', () => {
  it('accepts exactly 12 digits', () => {
    expect(isValidAadhaar('123412341234')).toBe(true);
  });

  it.each(['12345', '1234123412345', '12341234123a', 'abcdefghijkl', '1234-1234-123', '1234 1234 1234', '12341234123!', ' 123412341234', '१२३४१२३४१२३४'])(
    'refuses %j with the quoted message',
    (v) => {
      expect(isValidAadhaar(v)).toBe(false);
      expect(aadhaarError(v)).toBe('Aadhaar Number is not valid');
    },
  );

  it('says nothing for an empty field or a valid number', () => {
    expect(aadhaarError('')).toBeUndefined();
    expect(aadhaarError('123412341234')).toBeUndefined();
    expect(AADHAAR_INVALID_MESSAGE).toBe('Aadhaar Number is not valid');
  });

  it('masks all but the last four digits', () => {
    expect(maskAadhaar('123412341234')).toBe('XXXX XXXX 1234');
    expect(maskAadhaar('12')).toBe('XX');
  });
});
