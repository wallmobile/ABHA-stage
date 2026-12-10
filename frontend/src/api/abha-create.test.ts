import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { abhaCreateApi, type AbhaConsent } from './abha-create';

const consent: AbhaConsent = {
  termsAccepted: true, aadhaarSharing: true, recordLinking: true, recordSharing: true, anonymisedUse: true,
  workerConfirmed: true, beneficiaryConfirmed: true,
};
const ID = '11111111-1111-4111-8111-111111111111';

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

/** The one request the call made: [path after /api/bff/, method, parsed body]. */
async function sent(call: () => Promise<unknown>) {
  await call();
  expect(fetchMock).toHaveBeenCalledTimes(1);
  const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
  return { path: url.replace('/api/bff/', ''), method: init.method, body: init.body ? JSON.parse(init.body as string) : undefined };
}

describe('abhaCreateApi', () => {
  it('starts with the Aadhaar number and consent', async () => {
    const r = await sent(() => abhaCreateApi.startWithAadhaar({ facilityId: ID, aadhaar: '123412341234', consent }));
    expect(r).toEqual({ path: 'abdm/enrol/otp', method: 'POST', body: { facilityId: ID, aadhaar: '123412341234', consent } });
  });

  it('sends nothing for an invalid Aadhaar number', async () => {
    for (const aadhaar of ['12345', '1234123412345', '12341234123a', '1234-1234-123']) {
      await expect(abhaCreateApi.startWithAadhaar({ facilityId: ID, aadhaar, consent })).rejects.toMatchObject({ message: 'Aadhaar Number is not valid' });
      await expect(abhaCreateApi.resendAadhaarOtp(ID, aadhaar)).rejects.toMatchObject({ message: 'Aadhaar Number is not valid' });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('starts, polls and completes a face authentication, and sends nothing for an invalid Aadhaar number', async () => {
    expect(await sent(() => abhaCreateApi.startWithFace({ facilityId: ID, aadhaar: '123412341234', consent }))).toEqual({
      path: 'abdm/enrol/face', method: 'POST', body: { facilityId: ID, aadhaar: '123412341234', consent },
    });
    fetchMock.mockClear();
    expect(await sent(() => abhaCreateApi.faceStatus(ID))).toEqual({ path: `abdm/enrol/${ID}/face/status`, method: 'GET', body: undefined });
    fetchMock.mockClear();
    expect(await sent(() => abhaCreateApi.completeFace(ID, '123412341234', '9876543210'))).toEqual({
      path: `abdm/enrol/${ID}/face/complete`, method: 'POST', body: { aadhaar: '123412341234', mobile: '9876543210' },
    });
    fetchMock.mockClear();
    for (const aadhaar of ['', '12345', '12341234123a']) {
      await expect(abhaCreateApi.startWithFace({ facilityId: ID, aadhaar, consent })).rejects.toMatchObject({ message: 'Aadhaar Number is not valid' });
      await expect(abhaCreateApi.completeFace(ID, aadhaar, '9876543210')).rejects.toMatchObject({ message: 'Aadhaar Number is not valid' });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('resends and verifies the Aadhaar OTP on the same session', async () => {
    expect(await sent(() => abhaCreateApi.resendAadhaarOtp(ID, '123412341234'))).toEqual({
      path: `abdm/enrol/${ID}/resend`, method: 'POST', body: { aadhaar: '123412341234' },
    });
    fetchMock.mockClear();
    expect(await sent(() => abhaCreateApi.verifyAadhaarOtp(ID, '123456', '9876543210'))).toEqual({
      path: `abdm/enrol/${ID}/verify`, method: 'POST', body: { otp: '123456', mobile: '9876543210' },
    });
  });

  it('sends and verifies the communication mobile OTP', async () => {
    expect(await sent(() => abhaCreateApi.sendMobileOtp(ID, '9876543210'))).toEqual({
      path: `abdm/enrol/${ID}/mobile/otp`, method: 'POST', body: { mobile: '9876543210' },
    });
    fetchMock.mockClear();
    expect(await sent(() => abhaCreateApi.verifyMobileOtp(ID, '9876543210', '654321'))).toEqual({
      path: `abdm/enrol/${ID}/mobile/verify`, method: 'POST', body: { mobile: '9876543210', otp: '654321' },
    });
  });

  it('gets suggestions and creates the address', async () => {
    expect(await sent(() => abhaCreateApi.addressSuggestions(ID))).toEqual({
      path: `abdm/enrol/${ID}/address-suggestions`, method: 'GET', body: undefined,
    });
    fetchMock.mockClear();
    expect(await sent(() => abhaCreateApi.createAddress(ID, 'rahul.sharma'))).toEqual({
      path: `abdm/enrol/${ID}/address`, method: 'POST', body: { abhaAddress: 'rahul.sharma' },
    });
  });

  it('reads the session and the card', async () => {
    expect(await sent(() => abhaCreateApi.session(ID))).toEqual({ path: `abdm/sessions/${ID}`, method: 'GET', body: undefined });
    fetchMock.mockClear();
    expect(await sent(() => abhaCreateApi.card(ID))).toEqual({ path: `abdm/sessions/${ID}/card`, method: 'GET', body: undefined });
  });

  it('passes the server message through on a failure', async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ message: 'Invalid Aadhaar OTP value.' }), { status: 422 }));
    await expect(abhaCreateApi.verifyAadhaarOtp(ID, '000000', '9876543210')).rejects.toMatchObject({ status: 422, message: 'Invalid Aadhaar OTP value.' });
  });
});
