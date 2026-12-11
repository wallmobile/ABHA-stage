import { abhaApi } from '../features/abha/api';
import { EMPTY_CONSENT } from '../features/abha/consent';
import { abhaAddressRules, addressLocalPart, digitsOnly, isValidMobile, isValidOtp, secondsUntil } from '../features/abha/rules';

jest.mock('../api/client', () => ({ apiFetch: jest.fn(async () => ({})), ApiError: class extends Error {} }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
const apiFetch = require('../api/client').apiFetch as jest.Mock;

describe('OTP and mobile rules', () => {
  it('takes exactly six digits for an OTP', () => {
    expect(isValidOtp('123456')).toBe(true);
    for (const bad of ['12345', '1234567', '12345a', '']) expect(isValidOtp(bad)).toBe(false);
  });

  it('takes a 10-digit Indian mobile starting 6 to 9', () => {
    expect(isValidMobile('9876543210')).toBe(true);
    for (const bad of ['5876543210', '987654321', '98765432100', '98765 43210', '']) expect(isValidMobile(bad)).toBe(false);
    expect(digitsOnly('98-76 54a3210')).toBe('9876543210');
  });

  it('counts the resend wait down to zero, never below', () => {
    const now = Date.parse('2026-12-11T10:00:00Z');
    expect(secondsUntil('2026-12-11T10:00:30Z', now)).toBe(30);
    expect(secondsUntil('2026-12-11T10:00:00.400Z', now)).toBe(1);
    expect(secondsUntil('2026-12-11T09:59:00Z', now)).toBe(0);
  });
});

describe('ABHA address rules (CRT_ABHA_112)', () => {
  const ok = (v: string) => abhaAddressRules(v, 'sbx').every((r) => r.ok);

  it('accepts a good address', () => {
    expect(ok('asha.rao91')).toBe(true);
    expect(ok('asharao1991')).toBe(true);
  });

  it.each([
    ['too short', 'ab'],
    ['too long', 'abcdefghijklmnopqrstu'],
    ['two dots', 'a.b.c.defg'],
    ['two underscores', 'a_b_c_defg'],
    ['leading dot', '.abcdefgh'],
    ['trailing underscore', 'abcdefgh_'],
    ['symbols', 'abc$defgh'],
    ['empty', ''],
  ])('rejects %s', (_name, value) => {
    expect(ok(value)).toBe(false);
  });

  it('counts the suffix in the length', () => {
    // 4 + "@sbx" (4) = 8 is the shortest allowed.
    expect(ok('abcd')).toBe(true);
    expect(ok('abc')).toBe(false);
  });

  it('keeps only the part before the @ of a suggestion', () => {
    expect(addressLocalPart(' Asha.Rao91@sbx ')).toBe('asha.rao91');
  });
});

describe('ABHA creation calls', () => {
  beforeEach(() => apiFetch.mockClear());

  it('sends each step to the backend path the web desk uses', async () => {
    await abhaApi.resend('s1', '234567890124');
    await abhaApi.verifyOtp('s1', '123456', '9876543210');
    await abhaApi.sendMobileOtp('s1', '9876543210');
    await abhaApi.verifyMobileOtp('s1', '9876543210', '123456');
    await abhaApi.suggestions('s1');
    await abhaApi.createAddress('s1', 'asharao1991');
    await abhaApi.session('s1');
    expect(apiFetch.mock.calls).toEqual([
      ['/api/v1/abdm/enrol/s1/resend', { method: 'POST', body: { aadhaar: '234567890124' } }],
      ['/api/v1/abdm/enrol/s1/verify', { method: 'POST', body: { otp: '123456', mobile: '9876543210' } }],
      ['/api/v1/abdm/enrol/s1/mobile/otp', { method: 'POST', body: { mobile: '9876543210' } }],
      ['/api/v1/abdm/enrol/s1/mobile/verify', { method: 'POST', body: { mobile: '9876543210', otp: '123456' } }],
      ['/api/v1/abdm/enrol/s1/address-suggestions'],
      ['/api/v1/abdm/enrol/s1/address', { method: 'POST', body: { abhaAddress: 'asharao1991' } }],
      ['/api/v1/abdm/sessions/s1'],
    ]);
  });

  it('starts with the consent block and the Aadhaar number', async () => {
    await abhaApi.start({ facilityId: 'f1', aadhaar: '234567890124', consent: EMPTY_CONSENT, beneficiaryName: 'Asha' });
    const [path, opts] = apiFetch.mock.calls[0];
    expect(path).toBe('/api/v1/abdm/enrol/otp');
    expect(opts.body.facilityId).toBe('f1');
    expect(opts.body.consent.beneficiaryName).toBe('Asha');
  });
});
