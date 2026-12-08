import { constants, generateKeyPairSync, privateDecrypt, randomUUID } from 'node:crypto';
import type { AbdmFetch } from './abdm-client';

/**
 * SIMULATED ABDM for local development and automated tests. It is not ABDM: nothing leaves the process and a
 * success here proves nothing about sandbox behaviour. Every record it produces is tagged environment=mock.
 *
 * Test values: OTP 123456 succeeds, 000000 is expired, anything else is wrong.
 *   Aadhaar 999999999999 -> rate limited; 888888888888 -> service unavailable; 777777777777 -> already has an ABHA.
 *   ABHA number 00-0000-0000-0000 or an address starting "nouser" -> not found.
 *   The Aadhaar-linked mobile is 9000012345: enrolling with any other number requires a mobile OTP.
 *   Aadhaar 555555555555 (login) -> no ABHA on that Aadhaar. Mobile 9000000000 (search) -> no ABHA on that mobile.
 */
export const MOCK_OTP = '123456';
export const MOCK_ABHA = '91-1111-2222-3333';

export function createMockAbdm() {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const der = publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
  const txns = new Map<string, { identifier: string; hint?: string; token?: string }>();
  const tokens = new Map<string, { abha: string; address: string; mobile?: string }>();
  const calls: { url: string; method: string; headers: Record<string, string>; body: any }[] = [];

  const decrypt = (v: string) =>
    privateDecrypt({ key: privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha1' }, Buffer.from(v, 'base64')).toString('utf8');
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const fail = (status: number, code: string, message: string) => json(status, { code, message });

  const person = (abha: string, address: string) => ({
    ABHANumber: abha, abhaNumber: abha, preferredAbhaAddress: address, abhaAddress: address,
    name: 'Asha Simulated Rao', fullName: 'Asha Simulated Rao', firstName: 'Asha', middleName: 'Simulated', lastName: 'Rao',
    gender: 'F', dayOfBirth: '5', monthOfBirth: '7', yearOfBirth: '1991', mobile: '9000012345',
    address: 'Simulated Street 1', pincode: '560001', stateName: 'Karnataka', districtName: 'Bengaluru', kycVerified: true, status: 'ACTIVE',
  });
  const issue = (abha: string, address: string) => {
    const token = `mock-user-${randomUUID()}`;
    tokens.set(token, { abha, address });
    return { token, expiresIn: 1800, refreshToken: 'mock-refresh', refreshExpiresIn: 1296000 };
  };

  const fetch: AbdmFetch = async (url, init) => {
    const path = new URL(url).pathname;
    const headers = init.headers as Record<string, string>;
    const body = init.body ? JSON.parse(init.body as string) : undefined;
    calls.push({ url, method: init.method ?? 'GET', headers, body });

    if (path.endsWith('/gateway/v3/sessions')) return json(202, { accessToken: 'mock-gateway-token', expiresIn: 1200, tokenType: 'bearer' });
    if (path.endsWith('/public/certificate')) return json(200, { publicKey: der, encryptionAlgorithm: 'RSA/ECB/OAEPWithSHA-1AndMGF1Padding' });
    if (path.endsWith('/patient-share/v3/on-share')) return json(202, {});

    if (path.endsWith('/phr/web/login/abha/search')) {
      if (body.abhaAddress.startsWith('nouser')) return fail(400, 'ABDM-1211', 'User not found.');
      return json(200, { healthIdNumber: MOCK_ABHA, abhaAddress: body.abhaAddress, authMethods: ['MOBILE_OTP', 'AADHAAR_OTP'], blockedAuthMethods: [], status: 'ACTIVE' });
    }

    if (path.endsWith('/profile/account/abha/search')) {
      if (decrypt(body.mobile) === '9000000000') return json(404, { error: { code: 'ABDM-1114', message: 'User not found.' } });
      const entry = (index: number, suffix: string, name: string) => ({
        index, ABHANumber: `xx-xxxx-xxxx-XX${suffix}`, name, gender: 'F', kycVerified: 'true', authMethods: ['AADHAAR_OTP', 'MOBILE_OTP'],
      });
      return json(200, [{ txnId: randomUUID(), ABHA: [entry(1, '33', 'Asha Simulated Rao'), entry(2, '44', 'Ravi Simulated Rao')] }]);
    }

    if (path.endsWith('/profile/account/request/otp')) {
      const token = (headers['X-token'] ?? '').replace('Bearer ', '');
      if (!tokens.has(token)) return fail(401, '900901', 'Invalid Credentials');
      const mobile = decrypt(body.loginId);
      const txnId = randomUUID();
      txns.set(txnId, { identifier: mobile, hint: 'profile-mobile', token });
      return json(200, { txnId, message: `OTP sent to mobile number ending ******${mobile.slice(-4)}` });
    }

    if (path.endsWith('/request/otp')) {
      let identifier = decrypt(body.loginId);
      if (body.loginHint === 'index') identifier = identifier === '2' ? '91-1111-2222-4444' : MOCK_ABHA;
      if (identifier === '999999999999') return fail(429, 'ABDM-1022', 'Too many requests');
      if (identifier === '888888888888') return fail(503, 'ABDM-1024', 'Service unavailable');
      const txnId = body.txnId || randomUUID();
      txns.set(txnId, { identifier: body.loginHint === 'mobile' ? (txns.get(txnId)?.identifier ?? identifier) : identifier, hint: body.loginHint });
      // The Aadhaar-linked mobile ends in 2345; an OTP to another mobile names that number's own last digits.
      const ending = body.loginHint === 'mobile' ? identifier.slice(-4) : '2345';
      return json(200, { txnId, message: `OTP sent to mobile number ending ******${ending}` });
    }

    const otp = body?.authData?.otp;
    if (otp) {
      const txn = txns.get(otp.txnId);
      const value = decrypt(otp.otpValue);
      if (!txn || value === '000000') return fail(400, 'ABDM-1017', 'Invalid transaction, either the transaction is expired or not found');
      if (value !== MOCK_OTP) return fail(422, 'ABDM-1204', 'UIDAI Error code : 400 : Invalid Aadhaar OTP value.');

      if (path.endsWith('/enrol/byAadhaar')) {
        const exists = txn.identifier === '777777777777';
        // A stable, distinct synthetic ABHA number per synthetic Aadhaar.
        const abha = `91-${txn.identifier.slice(0, 4)}-${txn.identifier.slice(4, 8)}-${txn.identifier.slice(8, 12)}`;
        const p = person(abha, `asha${txn.identifier.slice(-4)}@sbx`);
        return json(200, {
          message: exists ? 'This account already exist' : 'Account created successfully', isNew: !exists, txnId: otp.txnId,
          tokens: issue(abha, p.abhaAddress),
          ABHAProfile: { ...p, mobile: body.authData.otp.mobile === p.mobile ? p.mobile : undefined, phrAddress: [p.abhaAddress], dob: '05-07-1991' },
        });
      }
      if (path.endsWith('/auth/byAbdm')) return json(200, { authResult: 'success', message: 'Mobile number linked successfully', txnId: otp.txnId });
      if (path.endsWith('/profile/account/verify')) {
        const holder = txn.hint === 'profile-mobile' ? tokens.get(txn.token!) : undefined;
        if (!holder) return fail(400, 'ABDM-1017', 'Invalid transaction, either the transaction is expired or not found');
        holder.mobile = txn.identifier;
        return json(200, { txnId: otp.txnId, authResult: 'success', message: 'Mobile Number linked successfully', accounts: [{ ABHANumber: holder.abha }] });
      }
      if (txn.identifier === '00-0000-0000-0000') return fail(404, 'ABDM-1114', 'User not found.');
      if (txn.hint === 'aadhaar') {
        if (txn.identifier === '555555555555') return fail(404, 'ABDM-1114', 'No ABHA user registered with this Aadhaar number.');
        txn.identifier = `91-${txn.identifier.slice(0, 4)}-${txn.identifier.slice(4, 8)}-${txn.identifier.slice(8, 12)}`;
      }
      if (path.includes('/phr/web/')) {
        return json(200, {
          authResult: 'success', message: 'OTP verified successfully',
          users: [{ abhaAddress: txn.identifier, abhaNumber: MOCK_ABHA, fullName: 'Asha Simulated Rao', status: 'ACTIVE' }],
          tokens: issue(MOCK_ABHA, txn.identifier),
        });
      }
      return json(200, {
        authResult: 'success', message: 'OTP verified successfully', txnId: otp.txnId, ...issue(txn.identifier, 'asha.rao@sbx'),
        accounts: [{ ABHANumber: txn.identifier, preferredAbhaAddress: 'asha.rao@sbx', name: 'Asha Simulated Rao', status: 'ACTIVE' }],
      });
    }

    if (path.endsWith('/enrol/suggestion')) return json(200, { txnId: headers.TRANSACTION_ID, abhaAddressList: ['asha.rao91', 'asharao1991', 'rao.asha05'] });
    if (path.endsWith('/enrol/abha-address')) {
      if (body.abhaAddress.startsWith('taken')) return fail(400, 'ABDM-MOCK', 'ABHA address is already taken');
      return json(200, { txnId: body.txnId, preferredAbhaAddress: `${body.abhaAddress}@sbx` });
    }

    const holder = tokens.get((headers['X-token'] ?? '').replace('Bearer ', ''));
    if (!holder) return fail(400, 'ABDM-MOCK', 'invalid X-token');
    if (path.endsWith('/abha-card') || path.endsWith('/phr-card')) {
      return new Response(Buffer.from('SIMULATED ABHA CARD'), { status: 200, headers: { 'content-type': 'text/plain' } });
    }
    return json(200, { ...person(holder.abha, holder.address), ...(holder.mobile ? { mobile: holder.mobile } : {}) });
  };

  return { fetch, calls, decrypt };
}
