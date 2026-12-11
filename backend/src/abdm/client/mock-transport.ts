import { constants, createHash, generateKeyPairSync, privateDecrypt, randomUUID } from 'node:crypto';
import { encrypt as fideliusEncrypt, generateKeyMaterial } from '../hip/fidelius';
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
 *
 * M3 (HIU): a consent request is answered by on-init, then the patient decides by the ABHA address: "deny..." denies,
 *   "expire..." expires, "pending..." waits, "two..." grants two artefacts (two HIPs), anything else grants. A data request is
 *   answered by on-request, then the simulated HIP pushes two encrypted FHIR pages to the data push address.
 *
 * M2 (HIE-CM): calls are accepted with 202 and answered by a simulated callback delivered to the sink the
 * linking service registers, through the same checks a real callback passes.
 *   Link token for an address starting "nouser" -> refused at once (ABDM-9999); the same refused request
 *   again -> ABDM-1092 (duplicate). An address starting "nomatch" -> accepted, then a callback with an error;
 *   "silent" -> accepted and never answered.
 *   Linking without a token the simulator issued -> ABDM-1026. A count that differs from the care contexts
 *   listed -> callback error ABDM-1037.
 */
export const MOCK_OTP = '123456';
/** The simulator instance (mock mode only), so the linking service can receive its callbacks. */
export const ABDM_MOCK = Symbol('ABDM_MOCK');
export type MockAbdm = ReturnType<typeof createMockAbdm>;
export const MOCK_ABHA = '91-1111-2222-3333';

export function createMockAbdm() {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const der = publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
  const txns = new Map<string, { identifier: string; hint?: string; token?: string; mobileOtp?: boolean }>();
  /** Short-lived transfer tokens issued by a mobile OTP verification, and the ABHAs each may be exchanged for. */
  const transfers = new Map<string, { accounts: string[] }>();
  const tokens = new Map<string, { abha: string; address: string; mobile?: string }>();
  /** Face authentication transactions: the first poll answers PENDING, the next ones the status a test chose (default COMPLETE). */
  const faceTxns = new Map<string, { polls: number }>();
  let faceOutcome = 'COMPLETE';
  const calls: { url: string; method: string; headers: Record<string, string>; body: any; redirect?: string }[] = [];
  type Sink = (route: string, headers: { authorization: string; requestId: string; hipId?: string; timestamp: string }, body: unknown) => Promise<void>;
  let sink: Sink | undefined;
  const pending = new Set<Promise<void>>();
  // M3: callbacks and pushed pages go to the HIU service's own handlers.
  type HiuSink = (route: string, headers: { authorization: string; requestId: string; hiuId?: string; timestamp: string }, body: unknown) => Promise<void>;
  type PushSink = (token: string, headers: { authorization: string }, body: unknown) => Promise<void>;
  let hiuSink: HiuSink | undefined;
  let pushSink: PushSink | undefined;
  const consents = new Map<string, { request: any; requestId: string; hiuId: string; hipId: string; hipName: string; status: string }>();
  let corruptChecksum = false;
  const linkTokens = new Map<string, string>(); // token -> abha address
  const refused = new Set<string>();
  /** Lets a test make the receiving side (HIU) refuse a page, as a real one may. */
  let transferStatus = 202;
  let transferHook: ((body: any) => Promise<void> | void) | undefined;
  /** Answers an accepted call the way HIE-CM does: later, on our bridge. */
  // The gateway stamps its callback with its own clock; the request's TIMESTAMP stands in for it.
  let lastTimestamp = new Date().toISOString();
  const callBack = (route: string, hipId: string | undefined, body: unknown) => {
    if (!sink) return;
    const timestamp = lastTimestamp;
    const p = new Promise<void>((resolve) => setImmediate(resolve))
      .then(() => sink!(route, { authorization: 'Bearer mock-hiecm', requestId: randomUUID(), hipId, timestamp }, body))
      .catch(() => undefined)
      .finally(() => pending.delete(p));
    pending.add(p);
  };

  /** Delivers a simulated M3 callback to the HIU service, through the same checks a real one passes. */
  const hiuCallBack = (route: string, hiuId: string | undefined, body: unknown, after?: Promise<void>): Promise<void> => {
    if (!hiuSink) return Promise.resolve();
    const timestamp = lastTimestamp;
    const p: Promise<void> = (after ?? new Promise<void>((resolve) => setImmediate(resolve)))
      .then(() => hiuSink!(route, { authorization: 'Bearer mock-hiecm', requestId: randomUUID(), hiuId, timestamp }, body))
      .catch(() => undefined)
      .finally(() => pending.delete(p));
    pending.add(p);
    return p;
  };

  const decrypt = (v: string) =>
    privateDecrypt({ key: privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha1' }, Buffer.from(v, 'base64')).toString('utf8');
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const fail = (status: number, code: string, message: string) => json(status, { code, message });

  const person = (abha: string, address: string) => ({
    ABHANumber: abha, abhaNumber: abha, preferredAbhaAddress: address, abhaAddress: address,
    name: 'Asha Simulated Rao', fullName: 'Asha Simulated Rao', firstName: 'Asha', middleName: 'Simulated', lastName: 'Rao',
    gender: 'F', dayOfBirth: '5', monthOfBirth: '7', yearOfBirth: '1991', mobile: '9000012345',
    address: 'Simulated Street 1', pincode: '560001', stateName: 'Karnataka', districtName: 'Bengaluru',
    // An ABHA number ending 0000 is a non-KYC one in the simulator: its card cannot be downloaded.
    kycVerified: !abha.replace(/\D/g, '').endsWith('0000'), status: 'ACTIVE',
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
    calls.push({ url, method: init.method ?? 'GET', headers, body, redirect: init.redirect });

    if (path.endsWith('/gateway/v3/sessions')) return json(202, { accessToken: 'mock-gateway-token', expiresIn: 1200, tokenType: 'bearer' });
    if (path.endsWith('/public/certificate')) return json(200, { publicKey: der, encryptionAlgorithm: 'RSA/ECB/OAEPWithSHA-1AndMGF1Padding' });
    if (path.endsWith('/patient-share/v3/on-share')) return json(202, {});

    // ---- M2 ----
    const hip = headers['X-HIP-ID'];
    const answer = { requestId: headers['REQUEST-ID'] };
    if (headers.TIMESTAMP) lastTimestamp = headers.TIMESTAMP;
    if (path.endsWith('/hiecm/v3/token/generate-token')) {
      const key = JSON.stringify([hip, body]);
      if (refused.has(key)) return fail(400, 'ABDM-1092', 'Duplicate Link token request');
      if (String(body.abhaAddress ?? '').startsWith('nouser')) {
        refused.add(key);
        return fail(400, 'ABDM-9999', 'User not found');
      }
      // Accepted and never answered: what a HIP with no callback URL registered sees.
      if (String(body.abhaAddress ?? '').startsWith('silent')) return json(202, {});
      if (String(body.abhaAddress ?? '').startsWith('nomatch')) {
        callBack('hip/token/on-generate-token', hip, { abhaAddress: body.abhaAddress, error: { code: 'ABDM-1036', message: 'Data does not matched' }, response: answer });
        return json(202, {});
      }
      const token = `mock-link-${randomUUID()}`;
      linkTokens.set(token, body.abhaAddress);
      callBack('hip/token/on-generate-token', hip, { abhaAddress: body.abhaAddress, linkToken: token, response: answer });
      return json(202, {});
    }
    if (path.endsWith('/hiecm/hip/v3/link/carecontext')) {
      const owner = linkTokens.get(headers['X-LINK-TOKEN'] ?? '');
      if (!owner) return fail(400, 'ABDM-1026', 'Invalid Link Token');
      if (owner !== body.abhaAddress) {
        callBack('link/on_carecontext', hip, { abhaAddress: body.abhaAddress, error: { code: 'ABDM-1038', message: 'ABHA address and Link token mismatch' }, response: answer });
        return json(202, {});
      }
      const bad = (body.patient ?? []).some((p: { count: number; careContexts: unknown[] }) => p.count !== p.careContexts?.length);
      callBack('link/on_carecontext', hip, bad
        ? { abhaAddress: body.abhaAddress, error: { code: 'ABDM-1037', message: 'Counter and Care context count mismatch' }, response: answer }
        : { abhaAddress: body.abhaAddress, status: 'Successfully Linked care context', response: answer });
      return json(202, {});
    }
    if (path.endsWith('/hiecm/hip/v3/link/context/notify')) {
      callBack('links/context/on-notify', hip, { acknowledgement: { status: 'SUCCESS' }, response: answer });
      return json(202, {});
    }
    // Records pushed to an HIU: the HIU answers 202 for each page. Calls are kept so a test can play the HIU.
    if (path.endsWith('/health-information/transfer')) {
      if (!(init.headers as Record<string, string>).Authorization) return fail(401, '900901', 'Invalid Credentials');
      if (transferStatus === 202) {
        await transferHook?.(body);
        return json(202, {});
      }
      return fail(transferStatus, transferStatus === 400 ? '4500' : 'ABDM-MOCK', 'The simulated HIU refused the page');
    }
    // ---- M3 (we are the HIU) ----
    const hiu = headers['X-HIU-ID'];
    if (path.endsWith('/consent/v3/request/init')) {
      const c = body?.consent;
      if (!c?.purpose?.code) return fail(400, 'ABDM-9999', 'Consent purpose code cannot be null');
      const requestId = randomUUID();
      // The patient decides after ABDM has answered the request: the notice is delivered once on-init has been handled.
      const initDone = hiuCallBack('hiu/consent/request/on-init', c.hiu?.id, { consentRequest: { id: requestId }, response: answer });
      const address = String(c.patient?.id ?? '');
      const notify = (status: string, ids: string[]) =>
        hiuCallBack('hiu/consent/request/notify', c.hiu?.id, { notification: { consentRequestId: requestId, status, reason: null, consentArtefacts: ids.map((id) => ({ id })) } }, initDone);
      if (address.startsWith('pending')) return json(202, {});
      if (address.startsWith('deny')) notify('DENIED', []);
      else if (address.startsWith('expire')) notify('EXPIRED', []);
      else {
        // One request can produce one artefact per HIP.
        const hips = address.startsWith('two') ? [['MOCK-HIP-1', 'Mock Hospital One'], ['MOCK-HIP-2', 'Mock Hospital Two']] : [['MOCK-HIP-1', 'Mock Hospital One']];
        const ids = hips.map(([hipId, hipName]) => {
          const id = randomUUID();
          consents.set(id, { request: c, requestId, hiuId: c.hiu.id, hipId: hipId!, hipName: hipName!, status: 'GRANTED' });
          return id;
        });
        notify('GRANTED', ids);
      }
      return json(202, {});
    }
    if (path.endsWith('/consent/v3/request/status')) {
      hiuCallBack('hiu/consent/request/on-status', hiu, { consentRequest: { id: body.consentRequestId, status: 'REQUESTED' }, error: null, response: answer, resp: null });
      return json(202, {});
    }
    if (path.endsWith('/consent/v3/fetch')) {
      const k = consents.get(body?.consentId);
      if (!k) return fail(404, 'ABDM-1001', 'No data found');
      hiuCallBack('hiu/consent/on-fetch', hiu, {
        consent: {
          status: k.status,
          consentDetail: {
            consentId: body.consentId, hip: { id: k.hipId, name: k.hipName }, hiu: k.request.hiu, hiTypes: k.request.hiTypes, patient: k.request.patient, purpose: k.request.purpose,
            createdAt: new Date().toISOString(), requester: k.request.requester,
            permission: { accessMode: k.request.permission.accessMode, dateRange: k.request.permission.dateRange, dataEraseAt: k.request.permission.dataEraseAt, frequency: k.request.permission.frequency },
            dataEraseAt: k.request.permission.dataEraseAt, frequency: k.request.permission.frequency, lastUpdated: new Date().toISOString(),
            careContexts: [{ patientReference: 'mock-patient', careContextReference: 'MOCK-OPD-1' }], schemaVersion: 'v3', consentManager: { id: 'sbx' },
          },
          signature: Buffer.from('mock-signature').toString('base64'),
        },
        error: null, response: answer, resp: null,
      });
      return json(202, {});
    }
    if (path.endsWith('/data-flow/v3/health-information/request')) {
      const hi = body?.hiRequest;
      const k = consents.get(hi?.consent?.id);
      if (!k) return fail(404, 'ABDM-1001', 'No data found');
      if (k.status !== 'GRANTED') return fail(400, 'ABDM-1062', 'Consent not granted');
      const transactionId = randomUUID();
      hiuCallBack('hiu/health-information/on-request', hiu, { hiRequest: { transactionId, sessionStatus: 'REQUESTED' }, response: answer });
      // The simulated HIP then pushes two pages, each encrypted with fresh keys against the HIU's key material.
      const token = String(hi.dataPushUrl).split('/').pop()!;
      const peer = { publicKey: hi.keyMaterial.dhPublicKey.keyValue, nonce: hi.keyMaterial.nonce };
      const sample: [string, string, string][] = [['MOCK-OPD-1', '371530004', 'OP consultation'], ['MOCK-OPD-1', '440545006', 'Prescription']];
      const p = new Promise<void>((resolve) => setTimeout(resolve, 20)).then(async () => {
        for (const [i, [ref, code, title]] of sample.entries()) {
          const content = JSON.stringify({ resourceType: 'Bundle', type: 'document', entry: [{ resource: { resourceType: 'Composition', title, type: { coding: [{ system: 'http://snomed.info/sct', code }] } } }] });
          const own = generateKeyMaterial();
          await pushSink?.(token, { authorization: 'Bearer mock-hip' }, {
            pageNumber: i, pageCount: sample.length, transactionId,
            entries: [{ content: fideliusEncrypt(content, own, peer), media: 'application/fhir+json', checksum: createHash('md5').update(corruptChecksum ? `${content} ` : content).digest('hex'), careContextReference: ref }],
            keyMaterial: { cryptoAlg: 'ECDH', curve: 'Curve25519', dhPublicKey: { expiry: new Date(Date.now() + 86_400_000).toISOString(), parameters: 'Curve25519/32byte random key', keyValue: own.publicKey }, nonce: own.nonce },
          });
        }
      }).catch(() => undefined).finally(() => pending.delete(p));
      pending.add(p);
      return json(202, {});
    }
    if (/\/(consent\/v3\/request\/hiu\/on-notify|data-flow\/v3\/health-information\/notify)$/.test(path) && body?.notification?.notifier?.type === 'HIU') return json(202, {});
    if (path.endsWith('/consent/v3/request/hiu/on-notify')) return json(202, {});
    // Our answers to consent notices and data requests, and the transfer notification: accepted, nothing follows.
    if (/\/(consent\/v3\/request\/hip\/on-notify|data-flow\/v3\/health-information\/hip\/on-request|data-flow\/v3\/health-information\/notify)$/.test(path)) return json(202, {});
    // Our answers to ABDM's discovery and linking requests: accepted, nothing follows.
    if (/\/user-initiated-linking\/v3\/(patient\/care-context\/on-discover|link\/care-context\/on-init|link\/care-context\/on-confirm)$/.test(path)) {
      if (!body?.response?.requestId) return fail(400, 'ABDM-MOCK', 'response.requestId is required');
      return json(202, {});
    }
    if (path.endsWith('/hiecm/hip/v3/link/patient/links/sms/notify2')) {
      callBack('patients/sms/on-notify', body.notification?.hip?.id, { acknowledgement: { status: 'SUCCESS' }, response: answer });
      return json(202, {});
    }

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
      txns.set(txnId, {
        identifier: body.loginHint === 'mobile' ? (txns.get(txnId)?.identifier ?? identifier) : identifier, hint: body.loginHint,
        mobileOtp: Array.isArray(body.scope) && body.scope.includes('mobile-verify'),
      });
      // The Aadhaar-linked mobile ends in 2345; an OTP to another mobile names that number's own last digits.
      const ending = body.loginHint === 'mobile' ? identifier.slice(-4) : '2345';
      return json(200, { txnId, message: `OTP sent to mobile number ending ******${ending}` });
    }

    if (path.endsWith('/enrol/auth/init')) {
      const txnId = randomUUID();
      faceTxns.set(txnId, { polls: 0 });
      return json(200, { txnId, message: 'Transaction Id generated Successfully' });
    }
    if (path.endsWith('/enrol/capturePID')) {
      const t = faceTxns.get(body.txnId);
      if (!t) return fail(400, 'ABDM-1017', 'Invalid transaction, either the transaction is expired or not found');
      t.polls += 1;
      const status = t.polls === 1 ? 'PENDING' : faceOutcome;
      return json(200, { status, message: status === 'PENDING' ? 'Awaiting PID capture' : status === 'FAILED' ? 'Face authentication failed (PID error 300)' : 'Face authentication completed' });
    }
    if (path.endsWith('/enrol/byAadhaar') && body?.authData?.face) {
      const face = body.authData.face;
      const t = faceTxns.get(face.txnId);
      if (!t || t.polls < 2 || faceOutcome !== 'COMPLETE') return fail(400, 'ABDM-1017', 'Invalid transaction, either the transaction is expired or not found');
      const aadhaar = decrypt(face.aadhaar);
      const exists = aadhaar === '777777777777';
      const abha = `91-${aadhaar.slice(0, 4)}-${aadhaar.slice(4, 8)}-${aadhaar.slice(8, 12)}`;
      const p = person(abha, `asha${aadhaar.slice(-4)}@sbx`);
      // The simulator knows no Aadhaar-linked mobile for a face authentication: the mobile sent is the communication mobile.
      return json(200, {
        message: exists ? 'This account already exist' : 'Account created successfully', isNew: !exists, txnId: face.txnId,
        tokens: issue(abha, p.abhaAddress),
        ABHAProfile: { ...p, mobile: undefined, phrAddress: [p.abhaAddress], dob: '05-07-1991' },
      });
    }

    if (path.endsWith('/login/verify/user')) {
      const transfer = transfers.get((headers['T-token'] ?? '').replace('Bearer ', ''));
      if (!transfer) return fail(400, 'ABDM-MOCK', 'Invalid T-token');
      if (!transfer.accounts.includes(body.ABHANumber) || headers.ABHANumber !== body.ABHANumber) return fail(400, 'ABDM-MOCK', 'Invalid ABHA Number');
      return json(200, issue(body.ABHANumber, 'asha.rao@sbx'));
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
      if (txn.hint === 'mobile' && path.endsWith('/profile/login/verify')) {
        // Login by mobile number: a short-lived transfer token and every ABHA on the mobile.
        if (txn.identifier === '9000000000') return fail(404, 'ABDM-1114', 'User not found.');
        const mine = [MOCK_ABHA, '91-1111-2222-4444'];
        const transfer = `mock-transfer-${randomUUID()}`;
        transfers.set(transfer, { accounts: mine });
        const row = (abha: string, name: string) => ({ ABHANumber: abha, preferredAbhaAddress: 'asha.rao@sbx', name, gender: 'F', dob: '05-07-1991', status: 'ACTIVE', kycVerified: true, profilePhoto: 'x'.repeat(50) });
        return json(200, { authResult: 'success', message: 'OTP verified successfully', txnId: otp.txnId, token: transfer, expiresIn: 300, accounts: [row(mine[0]!, 'Asha Simulated Rao'), row(mine[1]!, 'Ravi Simulated Rao')] });
      }
      if (txn.hint === 'abha-number' && txn.mobileOtp && path.endsWith('/profile/login/verify')) {
        const account = [{ ABHANumber: txn.identifier, preferredAbhaAddress: 'asha.rao@sbx', name: 'Asha Simulated Rao', status: 'ACTIVE' }];
        // An ABHA number ending 5151 gets a final token with no refresh token: the exchange is then refused as not needed.
        if (txn.identifier.endsWith('5151')) {
          const final = issue(txn.identifier, 'asha.rao@sbx');
          return json(200, { authResult: 'success', message: 'OTP verified successfully', txnId: otp.txnId, token: final.token, expiresIn: final.expiresIn, accounts: account });
        }
        // A mobile OTP verification returns a transfer token (no refresh token), exchanged for the chosen ABHA.
        const transfer = `mock-transfer-${randomUUID()}`;
        transfers.set(transfer, { accounts: [txn.identifier] });
        return json(200, { authResult: 'success', message: 'OTP verified successfully', txnId: otp.txnId, token: transfer, expiresIn: 300, accounts: account });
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
    if (path.endsWith('/account/qrCode')) {
      // A 1x1 PNG: the simulator has no real QR code to draw.
      return new Response(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64'), { status: 200, headers: { 'content-type': 'image/png' } });
    }
    if (path.endsWith('/abha-card') || path.endsWith('/phr-card')) {
      return new Response(Buffer.from('SIMULATED ABHA CARD'), { status: 200, headers: { 'content-type': 'text/plain' } });
    }
    return json(200, { ...person(holder.abha, holder.address), ...(holder.mobile ? { mobile: holder.mobile } : {}) });
  };

  return {
    fetch, calls, decrypt,
    /** Where simulated callbacks go: the linking service's handler. */
    setCallbackSink: (fn: Sink) => { sink = fn; },
    /** M3: where the simulated ABDM delivers callbacks to the HIU, and the simulated HIP its pushed pages. */
    setHiuSink: (callbacks: HiuSink, push: PushSink) => { hiuSink = callbacks; pushSink = push; },
    /** M3 tests: the patient revokes (or lets expire) a consent they granted. */
    endConsent: (artefactId: string, status: 'REVOKED' | 'EXPIRED') => {
      const k = consents.get(artefactId);
      if (!k) return;
      k.status = status;
      hiuCallBack('hiu/consent/request/notify', k.hiuId, { notification: { consentRequestId: k.requestId, status, reason: null, consentArtefacts: [{ id: artefactId }] } });
    },
    consentIds: () => [...consents.keys()],
    /** M3 tests: the simulated HIP sends a checksum that does not match its content. */
    setCorruptChecksum: (on: boolean) => { corruptChecksum = on; },
    setTransferStatus: (status: number) => { transferStatus = status; },
    /** What a face authentication poll answers after the first PENDING: COMPLETE (default), FAILED or PENDING. */
    setFaceOutcome: (status: string) => { faceOutcome = status; },
    /** Runs after each page is accepted (a test can revoke the consent mid-transfer). */
    setTransferHook: (fn?: (body: any) => Promise<void> | void) => { transferHook = fn; },
    /** Resolves when every simulated callback sent so far has been handled. */
    async settled() {
      while (pending.size) await Promise.all([...pending]);
    },
  };
}
