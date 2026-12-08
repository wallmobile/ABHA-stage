import { constants, generateKeyPairSync, privateDecrypt } from 'node:crypto';
import { toAbdmException } from './client/errors';
import { rsaEncryptForAbdm } from './crypto';
import { addressProblem, dateOfBirthFrom, formatAbhaNumber, toProfile } from './profile';

describe('ABDM rules', () => {
  it('formats ABHA numbers and rejects bad ones', () => {
    expect(formatAbhaNumber('91111122223333')).toBe('91-1111-2222-3333');
    expect(formatAbhaNumber('91-1111-2222-3333')).toBe('91-1111-2222-3333');
    expect(formatAbhaNumber('1234')).toBeNull();
  });

  it('applies the published ABHA address rules', () => {
    expect(addressProblem('asha.rao91', 'sbx')).toBeNull();
    for (const bad of ['abc', 'a'.repeat(15), '.asharao', 'asharao_', 'a.b.cdef', 'a_b_cdef', 'asha rao']) {
      expect(addressProblem(bad, 'sbx')).not.toBeNull();
    }
  });

  it('never rolls an impossible date of birth forward', () => {
    expect(dateOfBirthFrom({ yearOfBirth: '1991', monthOfBirth: '2', dayOfBirth: '31' }).dateOfBirth).toBeNull();
    expect(dateOfBirthFrom({ dob: '05-07-1991' }).dateOfBirth).toBe('1991-07-05');
    expect(dateOfBirthFrom({ yearOfBirth: '1991' })).toEqual({ dateOfBirth: null, yearOfBirth: 1991 });
  });

  it('drops masked mobiles and photos from profiles', () => {
    const p = toProfile({ ABHANumber: '91-1111-2222-3333', mobile: '******1234', profilePhoto: 'xxxx', gender: 'F' });
    expect(p.mobile).toBeNull();
    expect(p.gender).toBe('FEMALE');
    expect(JSON.stringify(p)).not.toContain('xxxx');
  });

  it('encrypts with the algorithm ABDM names and refuses unknown ones', () => {
    const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const der = publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
    const out = rsaEncryptForAbdm('123456', der, 'RSA/ECB/OAEPWithSHA-1AndMGF1Padding');
    const back = privateDecrypt({ key: privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha1' }, Buffer.from(out, 'base64'));
    expect(back.toString()).toBe('123456');
    expect(() => rsaEncryptForAbdm('1', der, 'RSA/ECB/PKCS1Padding')).toThrow('Unsupported');
  });

  it('maps ABDM errors without ever returning 401 to our own clients', () => {
    const cases: [number, unknown, string][] = [
      [422, { code: 'ABDM-1204', message: 'UIDAI Error code : 400 : Invalid Aadhaar OTP value.' }, 'OTP_INVALID'],
      [400, { code: 'ABDM-1017: ', message: 'Invalid Transaction Id' }, 'TXN_EXPIRED'],
      [404, { code: 'ABDM-1114', message: 'User not found.' }, 'NOT_FOUND'],
      [429, {}, 'RATE_LIMITED'],
      [401, { code: '900901', message: 'Invalid Credentials' }, 'UNAVAILABLE'],
      [500, {}, 'UNAVAILABLE'],
      [400, { loginId: 'LoginId is invalid' }, 'REJECTED'],
    ];
    for (const [status, body, kind] of cases) {
      const e = toAbdmException(status, body);
      expect(e.kind).toBe(kind);
      expect(e.getStatus()).not.toBe(401);
    }
  });
});
