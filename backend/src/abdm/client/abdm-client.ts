import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { CLOCK, type Clock } from '../../common/clock';
import { PrismaService } from '../../prisma/prisma.service';
import { ABHA_CREATE_API, ABHA_ENROL_MOBILE_SCOPE, ABHA_ENROL_SCOPE } from '../api/abha-create.api';
import { rsaEncryptForAbdm } from '../crypto';
import { safeErrorSummary } from '../../common/safe-error';
import { AbdmSettings } from '../settings';
import { AbdmException, toAbdmException } from './errors';

/** Network layer. Mock mode replaces only this, so every header, body and encryption step is the real one. */
export const ABDM_FETCH = Symbol('ABDM_FETCH');
export type AbdmFetch = (url: string, init: RequestInit) => Promise<Response>;

const TIMEOUT_MS = 15_000;
const CERT_TTL_MS = 3_600_000;

export interface CallContext {
  tenantId?: string;
  facilityId?: string;
  correlationId?: string;
}

export type LoginMethod =
  | 'ABHA_OTP' | 'AADHAAR_OTP' | 'ADDRESS_MOBILE_OTP' | 'ADDRESS_AADHAAR_OTP'
  /** Login by the Aadhaar number itself, and by an ABHA picked from a mobile-number search. */
  | 'AADHAAR_NUMBER_OTP' | 'MOBILE_SEARCH_OTP'
  /** Login by the mobile number itself: the OTP comes first, then the person picks one of the ABHAs on it. */
  | 'MOBILE_NUMBER_OTP';
export const isAddressMethod = (m: string) => m.startsWith('ADDRESS_');

const loginShape = (m: LoginMethod) => {
  const profile = '/abha/api/v3/profile/login';
  if (m === 'AADHAAR_NUMBER_OTP') {
    const scope = ['abha-login', 'aadhaar-verify'];
    return { base: profile, scope, verifyScope: scope, loginHint: 'aadhaar', otpSystem: 'aadhaar' };
  }
  if (m === 'MOBILE_NUMBER_OTP') {
    const scope = ['abha-login', 'mobile-verify'];
    return { base: profile, scope, verifyScope: scope, loginHint: 'mobile', otpSystem: 'abdm' };
  }
  if (m === 'MOBILE_SEARCH_OTP') {
    const scope = ['abha-login', 'search-abha', 'mobile-verify'];
    return { base: profile, scope, verifyScope: ['abha-login', 'mobile-verify'], loginHint: 'index', otpSystem: 'abdm' };
  }
  const aadhaar = m.endsWith('AADHAAR_OTP');
  const address = isAddressMethod(m);
  const scope = [address ? 'abha-address-login' : 'abha-login', aadhaar ? 'aadhaar-verify' : 'mobile-verify'];
  return {
    base: address ? '/abha/api/v3/phr/web/login/abha' : profile,
    scope,
    verifyScope: scope,
    loginHint: address ? 'abha-address' : 'abha-number',
    otpSystem: aadhaar ? 'aadhaar' : 'abdm',
  };
};

export interface BridgeServicesResponse {
  bridge?: { id?: string; name?: string; url?: string; active?: boolean; blocklisted?: boolean };
  services?: { id?: string; name?: string; types?: string[]; active?: boolean; endpoints?: Record<string, unknown[]> }[];
}

interface SendOptions {
  body?: unknown;
  headers?: Record<string, string>;
  anonymous?: boolean;
  binary?: boolean;
  /** Set by the caller when a callback will answer the call and must be matched to it. */
  requestId?: string;
}

/**
 * Calls to ABDM. Paths, headers and bodies follow the NHA M1 and Scan and Register collections.
 * Nothing is retried automatically: repeating an OTP or enrolment call has side effects.
 */
@Injectable()
export class AbdmClient {
  private readonly logger = new Logger('AbdmClient');
  private session?: { token: string; until: number };
  private cert?: { publicKey: string; algorithm: string; until: number };

  constructor(
    private readonly settings: AbdmSettings,
    private readonly prisma: PrismaService,
    @Inject(ABDM_FETCH) private readonly fetcher: AbdmFetch,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  // ---- enrolment (Aadhaar OTP) ---------------------------------------------------------------

  async enrolRequestOtp(ctx: CallContext, aadhaar: string, txnId = '') {
    return this.abha<{ txnId: string; message?: string }>(ctx, 'enrol.request-otp', 'POST', ABHA_CREATE_API.requestOtp.path, {
      body: { txnId, scope: [...ABHA_ENROL_SCOPE], loginHint: 'aadhaar', loginId: await this.encrypt(ctx, aadhaar), otpSystem: 'aadhaar' },
    });
  }

  async enrolByAadhaar(ctx: CallContext, txnId: string, otp: string, mobile: string) {
    return this.abha<Record<string, any>>(ctx, 'enrol.by-aadhaar', 'POST', ABHA_CREATE_API.enrolByAadhaar.path, {
      body: {
        authData: { authMethods: ['otp'], otp: { txnId, otpValue: await this.encrypt(ctx, otp), mobile } },
        consent: { code: 'abha-enrollment', version: '1.4' },
      },
    });
  }

  /** Face authentication: a transaction id the patient's ABHA app is pointed at by a QR code. */
  faceInit(ctx: CallContext) {
    return this.abha<{ txnId?: string; message?: string }>(ctx, 'enrol.face-init', 'POST', ABHA_CREATE_API.faceInit.path, {
      body: { scope: ['abha-enrol', 'face-auth'] },
    });
  }

  /** Where the face authentication stands: PENDING, VERIFIED, FAILED or COMPLETE. Polled every 5 to 10 seconds. */
  faceStatus(ctx: CallContext, txnId: string) {
    return this.abha<Record<string, unknown>>(ctx, 'enrol.face-status', 'POST', ABHA_CREATE_API.faceStatus.path, {
      body: { scope: ['abha-enrol', 'face-verify'], txnId },
    });
  }

  async enrolByFace(ctx: CallContext, txnId: string, aadhaar: string, mobile: string) {
    return this.abha<Record<string, any>>(ctx, 'enrol.by-face', 'POST', ABHA_CREATE_API.enrolByAadhaar.path, {
      body: {
        authData: { authMethods: ['face_auth'], face: { txnId, aadhaar: await this.encrypt(ctx, aadhaar), mobile } },
        consent: { code: 'abha-enrollment', version: '1.4' },
      },
    });
  }

  async enrolMobileOtp(ctx: CallContext, txnId: string, mobile: string) {
    return this.abha<{ txnId: string; message?: string }>(ctx, 'enrol.mobile-otp', 'POST', ABHA_CREATE_API.requestOtp.path, {
      body: { txnId, scope: [...ABHA_ENROL_MOBILE_SCOPE], loginHint: 'mobile', loginId: await this.encrypt(ctx, mobile), otpSystem: 'abdm' },
    });
  }

  async enrolMobileVerify(ctx: CallContext, txnId: string, otp: string) {
    return this.abha<Record<string, any>>(ctx, 'enrol.mobile-verify', 'POST', ABHA_CREATE_API.authByAbdm.path, {
      body: { scope: [...ABHA_ENROL_MOBILE_SCOPE], authData: { authMethods: ['otp'], otp: { txnId, otpValue: await this.encrypt(ctx, otp) } } },
    });
  }

  addressSuggestions(ctx: CallContext, txnId: string) {
    return this.abha<{ abhaAddressList?: string[] }>(ctx, 'address.suggestions', 'GET', ABHA_CREATE_API.addressSuggestions.path, {
      headers: { TRANSACTION_ID: txnId },
    });
  }

  createAddress(ctx: CallContext, txnId: string, abhaAddress: string) {
    return this.abha<{ preferredAbhaAddress?: string }>(ctx, 'address.create', 'POST', ABHA_CREATE_API.createAddress.path, {
      body: { txnId, abhaAddress, preferred: 1 },
    });
  }

  // ---- authentication ------------------------------------------------------------------------

  /** Needs no gateway token (per the published collection). */
  searchAddress(ctx: CallContext, abhaAddress: string) {
    return this.abha<{ healthIdNumber?: string; abhaAddress?: string; authMethods?: string[]; blockedAuthMethods?: string[]; status?: string }>(
      ctx, 'address.search', 'POST', '/abha/api/v3/phr/web/login/abha/search', { body: { abhaAddress }, anonymous: true },
    );
  }

  /** Lists the ABHAs on a mobile number. Sends no OTP. */
  async searchByMobile(ctx: CallContext, mobile: string) {
    return this.abha<unknown>(ctx, 'abha.search-mobile', 'POST', '/abha/api/v3/profile/account/abha/search', {
      body: { scope: ['search-abha'], mobile: await this.encrypt(ctx, mobile) },
    });
  }

  async loginRequestOtp(ctx: CallContext, method: LoginMethod, identifier: string, searchTxnId?: string) {
    const s = loginShape(method);
    return this.abha<{ txnId: string; message?: string }>(ctx, 'login.request-otp', 'POST', `${s.base}/request/otp`, {
      body: {
        scope: s.scope, loginHint: s.loginHint, loginId: await this.encrypt(ctx, identifier), otpSystem: s.otpSystem,
        ...(searchTxnId ? { txnId: searchTxnId } : {}),
      },
    });
  }

  async loginVerify(ctx: CallContext, method: LoginMethod, txnId: string, otp: string) {
    const s = loginShape(method);
    return this.abha<Record<string, any>>(ctx, 'login.verify', 'POST', `${s.base}/verify`, {
      body: { scope: s.verifyScope, authData: { authMethods: ['otp'], otp: { txnId, otpValue: await this.encrypt(ctx, otp) } } },
    });
  }

  /**
   * Exchanges the short-lived T-token a mobile OTP verification returns for the user's X-token, for the ABHA that was chosen.
   * The published page lists the ABHA number and the transaction id both as headers and in its example body: both are sent.
   */
  loginVerifyUser(ctx: CallContext, transferToken: string, abhaNumber: string, txnId: string) {
    return this.abha<Record<string, any>>(ctx, 'login.verify-user', 'POST', '/abha/api/v3/profile/login/verify/user', {
      headers: { 'T-token': `Bearer ${transferToken}`, ABHANumber: abhaNumber, txnId },
      body: { ABHANumber: abhaNumber, txnId },
    });
  }

  // ---- profile and card ----------------------------------------------------------------------

  profile(ctx: CallContext, method: string, userToken: string) {
    const path = isAddressMethod(method) ? '/abha/api/v3/phr/web/login/profile/abha-profile' : ABHA_CREATE_API.profile.path;
    return this.abha<Record<string, any>>(ctx, 'profile.get', 'GET', path, { headers: { 'X-token': `Bearer ${userToken}` } });
  }

  card(ctx: CallContext, method: string, userToken: string) {
    const path = isAddressMethod(method) ? '/abha/api/v3/phr/web/login/profile/abha/phr-card' : ABHA_CREATE_API.card.path;
    return this.abha<{ contentType: string; base64: string }>(ctx, 'card.get', 'GET', path, {
      headers: { 'X-token': `Bearer ${userToken}` }, binary: true,
    });
  }

  /** The ABHA QR code image (profile management). Published for the ABHA number and enrolment tokens only. */
  qrCode(ctx: CallContext, userToken: string) {
    return this.abha<{ contentType: string; base64: string }>(ctx, 'qr.get', 'GET', '/abha/api/v3/profile/account/qrCode', {
      headers: { 'X-token': `Bearer ${userToken}` }, binary: true,
    });
  }

  /** Update the mobile on an ABHA (PROF_ABHA_601). Needs the X-token of an ABHA number login or enrolment. */
  async profileMobileOtp(ctx: CallContext, userToken: string, mobile: string) {
    return this.abha<{ txnId: string; message?: string }>(ctx, 'profile.mobile-otp', 'POST', '/abha/api/v3/profile/account/request/otp', {
      headers: { 'X-token': `Bearer ${userToken}` },
      body: { scope: ['abha-profile', 'mobile-verify'], loginHint: 'mobile', loginId: await this.encrypt(ctx, mobile), otpSystem: 'abdm' },
    });
  }

  async profileMobileVerify(ctx: CallContext, userToken: string, txnId: string, otp: string) {
    return this.abha<Record<string, any>>(ctx, 'profile.mobile-verify', 'POST', '/abha/api/v3/profile/account/verify', {
      headers: { 'X-token': `Bearer ${userToken}` },
      body: { scope: ['abha-profile', 'mobile-verify'], authData: { authMethods: ['otp'], otp: { txnId, otpValue: await this.encrypt(ctx, otp) } } },
    });
  }

  // ---- scan and register ---------------------------------------------------------------------

  async onShare(ctx: CallContext, body: unknown) {
    await this.send(ctx, 'share.on-share', 'POST', `${this.settings.gatewayUrl}/api/hiecm/patient-share/v3/on-share`, {
      body, headers: { Authorization: `Bearer ${await this.accessToken(ctx)}`, 'X-CM-ID': this.settings.cmId },
    });
  }

  // ---- M2: HIE-CM gateway (linking, notifications) ----------------------------------------------

  /**
   * A HIE-CM call answered later on a callback. The caller chooses the REQUEST-ID and records it before sending,
   * so a fast callback can never arrive for a request we do not know yet. Returns on 2xx (receipt, not outcome);
   * throws AbdmException on a synchronous refusal.
   */
  async hiecm(ctx: CallContext, operation: string, path: string, body: unknown, requestId: string, headers: Record<string, string> = {}) {
    await this.send(ctx, operation, 'POST', `${this.settings.gatewayUrl}${path}`, {
      body, requestId, headers: { Authorization: `Bearer ${await this.accessToken(ctx)}`, 'X-CM-ID': this.settings.cmId, ...headers },
    });
  }

  /**
   * Pushes one page of encrypted records straight to the HIU (not through the gateway), as the specification says,
   * with the gateway access token. The URL must already have passed checkPushUrl.
   */
  async pushHealthInformation(ctx: CallContext, url: string, body: unknown) {
    await this.send(ctx, 'm2.hi-transfer', 'POST', url, { body, headers: { Authorization: `Bearer ${await this.accessToken(ctx)}` } });
  }

  // ---- bridge (gateway) ---------------------------------------------------------------------------

  /** Tells ABDM where to send callbacks: PATCH /api/hiecm/gateway/v3/bridge/url, body {url}. Answered 202 with no body. */
  async setBridgeUrl(ctx: CallContext, url: string): Promise<void> {
    await this.send(ctx, 'bridge.set-url', 'PATCH', `${this.settings.gatewayUrl}/api/hiecm/gateway/v3/bridge/url`, {
      body: { url }, headers: { Authorization: `Bearer ${await this.accessToken(ctx)}`, 'X-CM-ID': this.settings.cmId },
    });
  }

  /** What ABDM holds for this client: GET /api/hiecm/gateway/v3/bridge-services. An empty answer (204) comes back as {}. */
  async getBridgeServices(ctx: CallContext) {
    return this.send<BridgeServicesResponse>(ctx, 'bridge.services', 'GET', `${this.settings.gatewayUrl}/api/hiecm/gateway/v3/bridge-services`, {
      headers: { Authorization: `Bearer ${await this.accessToken(ctx)}`, 'X-CM-ID': this.settings.cmId },
    });
  }

  // ---- diagnostics: each makes one real call and forgets what it got; nothing secret is returned ----

  /** Asks the gateway for a fresh access token (never the cached one) to prove the client id and secret work. */
  async checkGateway(ctx: CallContext): Promise<void> {
    this.session = undefined;
    await this.accessToken(ctx);
  }

  /** Fetches ABDM's encryption certificate afresh and proves we can encrypt with it. Returns only the algorithm name. */
  async checkCertificate(ctx: CallContext): Promise<{ algorithm: string }> {
    this.cert = undefined;
    await this.encrypt(ctx, '0');
    return { algorithm: this.cert!.algorithm };
  }

  // ---- internals -----------------------------------------------------------------------------

  private async accessToken(ctx: CallContext): Promise<string> {
    const now = this.clock.now().getTime();
    if (this.session && now < this.session.until) return this.session.token;
    const res = await this.send<{ accessToken?: string; expiresIn?: number }>(
      ctx, 'gateway.session', 'POST', `${this.settings.gatewayUrl}/api/hiecm/gateway/v3/sessions`,
      {
        body: { clientId: this.settings.clientId, clientSecret: this.settings.clientSecret, grantType: 'client_credentials' },
        headers: { 'X-CM-ID': this.settings.cmId },
      },
    );
    if (!res.accessToken) throw new AbdmException('UNAVAILABLE', 'ABDM did not issue an access token');
    // expiresIn is read as seconds; renew a minute early.
    this.session = { token: res.accessToken, until: now + Math.max((res.expiresIn ?? 600) - 60, 30) * 1000 };
    return res.accessToken;
  }

  private async encrypt(ctx: CallContext, value: string): Promise<string> {
    const now = this.clock.now().getTime();
    if (!this.cert || now >= this.cert.until) {
      const res = await this.abha<{ publicKey?: string; encryptionAlgorithm?: string }>(ctx, 'certificate.get', 'GET', '/abha/api/v3/profile/public/certificate', {});
      if (!res.publicKey || !res.encryptionAlgorithm) throw new AbdmException('UNAVAILABLE', 'ABDM did not return an encryption certificate');
      this.cert = { publicKey: res.publicKey, algorithm: res.encryptionAlgorithm, until: now + CERT_TTL_MS };
    }
    return rsaEncryptForAbdm(value, this.cert.publicKey, this.cert.algorithm);
  }

  private async abha<T>(ctx: CallContext, operation: string, method: 'GET' | 'POST', path: string, opts: SendOptions): Promise<T> {
    const auth: Record<string, string> = opts.anonymous ? {} : { Authorization: `Bearer ${await this.accessToken(ctx)}` };
    return this.send<T>(ctx, operation, method, `${this.settings.abhaUrl}${path}`, { ...opts, headers: { ...auth, ...opts.headers } });
  }

  private async send<T>(ctx: CallContext, operation: string, method: 'GET' | 'POST' | 'PATCH', url: string, opts: SendOptions): Promise<T> {
    this.settings.assertEnabled();
    const requestId = opts.requestId ?? randomUUID();
    const started = Date.now();
    const log = (httpStatus?: number, errorCode?: string) =>
      this.prisma.abdmLog
        .create({
          data: {
            direction: 'OUT', operation, environment: this.settings.mode, requestId, correlationId: ctx.correlationId,
            tenantId: ctx.tenantId, facilityId: ctx.facilityId, httpStatus, errorCode, durationMs: Date.now() - started,
          },
        })
        .catch((e: unknown) => this.logger.error(`Could not write ABDM log: ${safeErrorSummary(e)}`));

    let res: Response;
    try {
      res = await this.fetcher(url, {
        method,
        headers: {
          'REQUEST-ID': requestId,
          TIMESTAMP: this.clock.now().toISOString(),
          ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...opts.headers,
        },
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
        signal: AbortSignal.timeout(TIMEOUT_MS),
        // A redirect would carry our request, and for a push the gateway token, to a host nobody checked.
        redirect: 'error',
      });
    } catch (e) {
      const timeout = (e as Error).name === 'TimeoutError' || (e as Error).name === 'AbortError';
      await log(undefined, timeout ? 'TIMEOUT' : 'NETWORK');
      throw timeout
        ? new AbdmException('TIMEOUT', 'ABDM did not respond in time')
        : new AbdmException('UNAVAILABLE', 'Could not reach ABDM. Check the network and try again.');
    }

    if (res.ok && opts.binary) {
      await log(res.status);
      const contentType = res.headers.get('content-type') ?? 'application/octet-stream';
      return { contentType, base64: Buffer.from(await res.arrayBuffer()).toString('base64') } as T;
    }
    const text = await res.text();
    let data: unknown = {};
    try {
      if (text) data = JSON.parse(text);
    } catch {
      // A failure may carry no JSON body; the status alone then decides.
    }
    if (!res.ok) {
      const error = toAbdmException(res.status, data);
      // A rejected gateway token must not be reused; the next call authenticates afresh.
      if (res.status === 401) this.session = undefined;
      await log(res.status, error.abdmCode ?? error.kind);
      throw error;
    }
    await log(res.status);
    return data as T;
  }
}
