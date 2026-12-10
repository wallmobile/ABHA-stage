import { BadRequestException, ConflictException, HttpException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import type { AuthUser, RequestMeta } from '../common/auth.types';
import { CLOCK, type Clock } from '../common/clock';
import { requireFacility } from '../common/facility-scope';
import { isUnique, notFound, tenantOf } from '../common/http';
import type { AbhaSession, Prisma } from '../generated/prisma/client';
import { patientMatchWhere } from '../patients/matching';
import { normalizeName } from '../patients/uhid';
import { JobsService } from '../jobs/jobs.service';
import { PrismaService } from '../prisma/prisma.service';
import { AbdmClient, isAddressMethod, type CallContext, type LoginMethod } from './client/abdm-client';
import { AADHAAR_INVALID_MESSAGE, isValidAadhaar } from './aadhaar';
import { AbdmException } from './client/errors';
import { FieldCrypto } from './crypto';
import { addressProblem, formatAbhaNumber, matchAadhaarMobile, profileHoldsMobile, toProfile, type AbhaProfile } from './profile';
import { AbdmSettings } from './settings';

// OTP rules from the M1 screen requirements.
/** CRT_ABHA_102: the terms, every declaration and both confirmations, before the Aadhaar number is sent. */
const REQUIRED_CONSENT: (keyof ConsentInput)[] = [
  'termsAccepted', 'aadhaarSharing', 'recordLinking', 'recordSharing', 'anonymisedUse', 'workerConfirmed', 'beneficiaryConfirmed',
];
function assertConsent(consent: ConsentInput) {
  if (REQUIRED_CONSENT.some((k) => consent[k] !== true)) {
    throw new BadRequestException('The terms and conditions, every declaration and both confirmations must be accepted before an ABHA can be created');
  }
}

/**
 * The PID error code of a failed face authentication. ABDM's published example shows only status and message, so the
 * code is taken from whichever field carries it (to confirm in the sandbox), or else from the message itself.
 */
function pidErrorCode(res: Record<string, unknown>): string | null {
  const nested = res.error && typeof res.error === 'object' ? (res.error as Record<string, unknown>).code : undefined;
  for (const v of [res.pidErrorCode, res.errorCode, res.code, nested]) {
    if ((typeof v === 'string' && v.trim()) || typeof v === 'number') return String(v).trim();
  }
  const inMessage = typeof res.message === 'string' ? /\b(?:PID\s*)?error(?:\s*code)?\s*[:#-]?\s*([A-Z]*-?\d+)/i.exec(res.message) : null;
  return inMessage?.[1] ?? null;
}

const RESEND_AFTER_MS = 60_000;
const MAX_RESENDS = 2;
const RESEND_BLOCK_MS = 30 * 60_000;
// Our own limits: ABDM publishes no OTP lifetime or attempt count.
const OTP_WINDOW_MS = 10 * 60_000;
const MAX_ATTEMPTS = 5;
const LINK_WINDOW_MS = 30 * 60_000;

export interface ConsentInput {
  termsAccepted: boolean;
  aadhaarSharing: boolean;
  recordLinking: boolean;
  recordSharing: boolean;
  anonymisedUse: boolean;
  workerConfirmed: boolean;
  beneficiaryConfirmed: boolean;
  beneficiaryName?: string;
}

const conflict = (code: string, message: string, extra: object = {}) => new ConflictException({ message, code, ...extra });

const NO_ABHA_ON_MOBILE =
  'ABHA details not found. We did not find any ABHA number linked to this mobile number. Please use an ABHA-linked mobile number.';

/** Kept encrypted on a mobile-search session. The mobile number itself is not stored. */
interface SearchState {
  searchTxnId: string;
  accounts: { index: number; abhaNumberMasked: string; name: string; gender: string | null; kycVerified: boolean }[];
  chosen?: number;
}

/** Kept encrypted on a mobile number login after the OTP: the short-lived token and the ABHAs the person may pick from. */
interface TransferState {
  kind: 'TRANSFER';
  tToken: string;
  tTxnId: string;
  accounts: { index: number; abhaNumberMasked: string; name: string; gender: string | null; kycVerified: boolean; raw: Record<string, any> }[];
}
const maskAbhaNumber = (n: string) => (n.replace(/\D/g, '').length >= 4 ? `xx-xxxx-xxxx-${n.replace(/\D/g, '').slice(-4)}` : 'xx-xxxx-xxxx-xxxx');

@Injectable()
export class AbhaService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly client: AbdmClient,
    private readonly crypto: FieldCrypto,
    private readonly settings: AbdmSettings,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly jobs: JobsService,
  ) {}

  private now() {
    return this.clock.now();
  }

  private ctx(user: AuthUser, facilityId: string, meta: RequestMeta): CallContext {
    return { tenantId: user.tenantId ?? undefined, facilityId, correlationId: meta.correlationId };
  }

  private record(user: AuthUser, meta: RequestMeta, action: string, resourceId: string, metadata?: Record<string, string | number | boolean | null>) {
    return this.audit.record({ action, resourceType: 'AbhaSession', resourceId, tenantId: user.tenantId, userId: user.id, metadata }, meta);
  }

  // ---- creation ------------------------------------------------------------------------------

  async startEnrolment(user: AuthUser, meta: RequestMeta, facilityId: string, aadhaar: string, consent: ConsentInput) {
    this.settings.assertEnabled();
    const facility = await requireFacility(this.prisma, user, facilityId);
    assertConsent(consent);
    const sent = await this.client.enrolRequestOtp(this.ctx(user, facility.id, meta), aadhaar);
    // The Aadhaar number is used for this one call only: it is not stored, logged or audited.
    const session = await this.createSession(user, facility.id, 'ENROL', 'AADHAAR_OTP', sent, undefined, {
      code: 'abha-enrollment', version: '1.4', language: 'en', ...consent,
      confirmedByUserId: user.id, confirmedByName: user.fullName, agreedAt: this.now().toISOString(),
    });
    await this.record(user, meta, 'abha.enrol.consent-and-otp', session.id, { consentVersion: '1.4' });
    return this.view(session);
  }

  async resendEnrolmentOtp(user: AuthUser, meta: RequestMeta, id: string, aadhaar: string) {
    const s = await this.pending(user, id, 'ENROL');
    this.assertMayResend(s);
    const sent = await this.client.enrolRequestOtp(this.ctx(user, s.facilityId, meta), aadhaar, s.txnId ?? '');
    return this.view(await this.afterResend(s, sent));
  }

  async verifyEnrolment(user: AuthUser, meta: RequestMeta, id: string, otp: string, mobile: string) {
    const s = await this.pending(user, id, 'ENROL');
    const ctx = this.ctx(user, s.facilityId, meta);
    const res = await this.attempt(user, meta, s, () => this.client.enrolByAadhaar(ctx, s.txnId!, otp, mobile));
    return this.finishEnrolment(user, meta, s, ctx, res, mobile, false);
  }

  /** What follows ABDM's answer to the creation call, whichever way the person was authenticated. */
  private async finishEnrolment(user: AuthUser, meta: RequestMeta, s: AbhaSession, ctx: CallContext, res: Record<string, any>, mobile: string, alwaysVerifyMobile: boolean) {
    const id = s.id;
    const token: string | undefined = res.tokens?.token;
    const enrolled = toProfile(res.ABHAProfile ?? {});
    if (!token || !enrolled.abhaNumber) throw await this.fail(user, meta, s, new AbdmException('REJECTED', res.message ?? 'ABDM did not return an ABHA number'));

    const account: { mobile?: unknown } = {};
    const profile = await this.fullProfile(ctx, s.method, token, enrolled, account);
    let done = await this.succeed(s, {
      profile, token, expiresIn: res.tokens?.expiresIn, txnId: res.txnId ?? s.txnId, message: res.message, isNew: res.isNew !== false,
    });
    // s.message is still the Aadhaar OTP message at this point.
    const mobileMatch = matchAadhaarMobile(mobile, [res.ABHAProfile?.mobile, account.mobile], s.message);
    // Face authentication gives no Aadhaar-linked mobile to compare with: the communication mobile is always verified by OTP.
    if (alwaysVerifyMobile || mobileMatch === 'none') {
      done = await this.prisma.abhaSession.update({ where: { id }, data: { mobileRequired: true, mobileEnc: this.crypto.encrypt(mobile) } });
    }
    await this.record(user, meta, 'abha.enrol.complete', id, { isNew: res.isNew !== false, mobileMatch });
    return this.view(done);
  }

  // ---- creation by face authentication ---------------------------------------------------------

  /** Consent first, then a transaction for the face authentication: the screen shows its QR code. */
  async startFaceEnrolment(user: AuthUser, meta: RequestMeta, facilityId: string, consent: ConsentInput) {
    this.settings.assertEnabled();
    const facility = await requireFacility(this.prisma, user, facilityId);
    assertConsent(consent);
    const sent = await this.client.faceInit(this.ctx(user, facility.id, meta));
    const session = await this.createSession(user, facility.id, 'ENROL', 'FACE_AUTH', sent, undefined, {
      code: 'abha-enrollment', version: '1.4', language: 'en', ...consent,
      confirmedByUserId: user.id, confirmedByName: user.fullName, agreedAt: this.now().toISOString(),
    });
    await this.record(user, meta, 'abha.enrol.face-qr', session.id, { consentVersion: '1.4' });
    return this.view(session);
  }

  /** Asks ABDM how the face authentication stands. Called by the screen every few seconds until it is COMPLETE or FAILED. */
  async faceStatus(user: AuthUser, meta: RequestMeta, id: string) {
    const s = await this.pending(user, id, 'ENROL');
    if (s.method !== 'FACE_AUTH') throw new NotFoundException('ABHA session not found');
    const res = await this.client.faceStatus(this.ctx(user, s.facilityId, meta), s.txnId!);
    const status = String(res.status ?? '').toUpperCase();
    const known = ['PENDING', 'VERIFIED', 'FAILED', 'COMPLETE'].includes(status) ? status : 'PENDING';
    // CRT_ABHA_109_FA: the PID error code and message are shown as ABDM returned them.
    return { status: known, message: typeof res.message === 'string' ? res.message : null, errorCode: known === 'FAILED' ? pidErrorCode(res) : null };
  }

  /** The face was authenticated: create the ABHA. The Aadhaar number comes from the screen again, as for a resend, and is not kept. */
  async completeFaceEnrolment(user: AuthUser, meta: RequestMeta, id: string, aadhaar: string, mobile: string) {
    const s = await this.pending(user, id, 'ENROL');
    if (s.method !== 'FACE_AUTH') throw new NotFoundException('ABHA session not found');
    const ctx = this.ctx(user, s.facilityId, meta);
    const res = await this.attempt(user, meta, s, () => this.client.enrolByFace(ctx, s.txnId!, aadhaar, mobile));
    return this.finishEnrolment(user, meta, s, ctx, res, mobile, true);
  }

  /**
   * Sends (or resends) the OTP for a communication mobile that is not the Aadhaar-linked one. The same resend
   * rules apply as everywhere: sixty seconds apart, two resends for one number.
   */
  async mobileOtp(user: AuthUser, meta: RequestMeta, id: string, mobile: string) {
    const s = await this.verified(user, id, 'ENROL');
    const resends = this.mobileResendCheck(s, mobile);
    const sent = await this.client.enrolMobileOtp(this.ctx(user, s.facilityId, meta), s.txnId!, mobile);
    const result = await this.mobileOtpSent(s, mobile, resends, sent, 'ENROL');
    await this.record(user, meta, 'abha.enrol.mobile-otp', id);
    return result;
  }

  /** Sixty seconds between sends, two resends for one number, then a 30 minute wait. Returns the new resend count. */
  private mobileResendCheck(s: AbhaSession, mobile: string) {
    const now = this.now();
    const sameNumber = !!s.mobileOtpSentAt && !!s.mobileEnc && this.crypto.decrypt(s.mobileEnc) === mobile;
    const since = s.mobileOtpSentAt ? now.getTime() - s.mobileOtpSentAt.getTime() : Number.POSITIVE_INFINITY;
    if (sameNumber && s.mobileResends >= MAX_RESENDS && since < RESEND_BLOCK_MS) {
      throw new HttpException({ message: 'Maximum OTP resend attempts reached. Please try again after 30 mins', code: 'OTP_RESEND_LIMIT' }, 429);
    }
    if (since < RESEND_AFTER_MS) {
      throw new HttpException({ message: `Wait ${Math.ceil((RESEND_AFTER_MS - since) / 1000)} seconds before sending another OTP`, code: 'OTP_RESEND_TOO_SOON' }, 429);
    }
    return sameNumber ? (s.mobileResends >= MAX_RESENDS ? 0 : s.mobileResends + 1) : 0;
  }

  private async mobileOtpSent(s: AbhaSession, mobile: string, resends: number, sent: { txnId?: string; message?: string }, purpose: 'ENROL' | 'UPDATE') {
    if (!sent.txnId) throw new AbdmException('REJECTED', sent.message ?? 'ABDM did not start a transaction');
    const now = this.now();
    await this.prisma.abhaSession.update({
      where: { id: s.id },
      data: { mobileTxnId: sent.txnId, mobileEnc: this.crypto.encrypt(mobile), mobileOtpSentAt: now, mobileResends: resends, mobileOtpPurpose: purpose },
    });
    return { message: sent.message ?? 'OTP sent', resendsLeft: MAX_RESENDS - resends, resendAvailableAt: new Date(now.getTime() + RESEND_AFTER_MS) };
  }

  /** The pending mobile OTP of this flow, sent to this number. */
  private pendingMobileOtp(s: AbhaSession, mobile: string, purpose: 'ENROL' | 'UPDATE') {
    if (!s.mobileTxnId || !s.mobileEnc || (s.mobileOtpPurpose ?? 'ENROL') !== purpose) throw new BadRequestException('Request a mobile OTP first');
    // The OTP proves only the number it was sent to.
    if (this.crypto.decrypt(s.mobileEnc) !== mobile) throw new BadRequestException('The OTP was sent to a different mobile number');
    return s.mobileTxnId;
  }

  private userToken(s: AbhaSession) {
    if (!s.userTokenEnc || !s.tokenExpiresAt || s.tokenExpiresAt <= this.now()) {
      throw new AbdmException('TXN_EXPIRED', 'The ABHA session has expired; verify the ABHA again');
    }
    return this.crypto.decrypt(s.userTokenEnc);
  }

  /** ABHA address logins have no published call to change the mobile; ABHA number and enrolment tokens do. */
  private canUpdateMobile(s: AbhaSession) {
    return s.status === 'VERIFIED' && !s.mobileRequired && !isAddressMethod(s.method)
      && !!s.userTokenEnc && !!s.tokenExpiresAt && s.tokenExpiresAt > this.now();
  }

  /**
   * Changes the mobile on the ABHA itself (VRFY_ABHA_101/201, PROF_ABHA_601): offered when the hospital record
   * holds a different number. The new number is proved by OTP before ABDM replaces the old one.
   */
  async updateMobileOtp(user: AuthUser, meta: RequestMeta, id: string, mobile: string) {
    const s = await this.completed(user, id);
    if (isAddressMethod(s.method)) {
      throw new BadRequestException('The mobile cannot be changed after an ABHA address login. Verify the ABHA by its number first.');
    }
    const token = this.userToken(s);
    const resends = this.mobileResendCheck(s, mobile);
    const sent = await this.client.profileMobileOtp(this.ctx(user, s.facilityId, meta), token, mobile);
    const result = await this.mobileOtpSent(s, mobile, resends, sent, 'UPDATE');
    await this.record(user, meta, 'abha.mobile-update.otp', id);
    return result;
  }

  async updateMobileVerify(user: AuthUser, meta: RequestMeta, id: string, otp: string, mobile: string) {
    const s = await this.completed(user, id);
    const txnId = this.pendingMobileOtp(s, mobile, 'UPDATE');
    const token = this.userToken(s);
    const ctx = this.ctx(user, s.facilityId, meta);
    const res = await this.client.profileMobileVerify(ctx, token, txnId, otp);
    if (String(res.authResult ?? '').toLowerCase() !== 'success') throw new AbdmException('OTP_INVALID', res.message ?? 'Mobile verification failed');
    // Read the profile again, so the screen shows the mobile the ABHA now holds rather than what we sent.
    const before = this.profileOf(s)!;
    const after = await this.fullProfile(ctx, s.method, token, { ...before, mobileShown: null });
    const confirmed = profileHoldsMobile(after.mobileShown, mobile);
    const profile = confirmed ? { ...after, mobile } : after;
    const updated = await this.prisma.abhaSession.update({
      where: { id },
      data: { profileEnc: this.crypto.encryptJson(profile), mobileTxnId: null, mobileEnc: null, mobileOtpPurpose: null, mobileOtpSentAt: null, mobileResends: 0 },
    });
    await this.record(user, meta, 'abha.mobile-update.done', id, { confirmedOnProfile: confirmed });
    return { ...(await this.view(updated)), mobileUpdate: { message: res.message ?? null, confirmedOnProfile: confirmed } };
  }

  async mobileVerify(user: AuthUser, meta: RequestMeta, id: string, otp: string, mobile: string) {
    const s = await this.verified(user, id, 'ENROL');
    const txnId = this.pendingMobileOtp(s, mobile, 'ENROL');
    const res = await this.client.enrolMobileVerify(this.ctx(user, s.facilityId, meta), txnId, otp);
    if (String(res.authResult ?? '').toLowerCase() !== 'success') throw new AbdmException('OTP_INVALID', res.message ?? 'Mobile verification failed');
    const profile = { ...this.profileOf(s)!, mobile };
    const updated = await this.prisma.abhaSession.update({
      where: { id }, data: { profileEnc: this.crypto.encryptJson(profile), mobileTxnId: null, mobileRequired: false, mobileEnc: null, mobileOtpPurpose: null },
    });
    await this.record(user, meta, 'abha.enrol.mobile-verified', id);
    return this.view(updated);
  }

  async addressSuggestions(user: AuthUser, meta: RequestMeta, id: string) {
    const s = await this.completed(user, id, 'ENROL');
    const res = await this.client.addressSuggestions(this.ctx(user, s.facilityId, meta), s.txnId!);
    return { suffix: this.settings.addressSuffix, suggestions: res.abhaAddressList ?? [] };
  }

  async createAddress(user: AuthUser, meta: RequestMeta, id: string, localPart: string) {
    const s = await this.completed(user, id, 'ENROL');
    const problem = addressProblem(localPart, this.settings.addressSuffix);
    if (problem) throw new BadRequestException(problem);
    let res: Awaited<ReturnType<AbdmClient['createAddress']>>;
    try {
      res = await this.client.createAddress(this.ctx(user, s.facilityId, meta), s.txnId!, localPart);
    } catch (e) {
      // CRT_ABHA_112: an address in use gets one clear message and two choices on the screen. ABDM publishes no code for it, so the
      // refusal is recognised by what it says (to confirm in the sandbox).
      if (e instanceof AbdmException && e.kind === 'REJECTED' && /already|taken|exist|in use|not available/i.test(e.message)) {
        throw conflict('ABHA_ADDRESS_EXISTS', 'ABHA address already exists.');
      }
      throw e;
    }
    const abhaAddress = res.preferredAbhaAddress;
    if (!abhaAddress) throw new AbdmException('REJECTED', 'ABDM did not confirm the ABHA address');
    const full = abhaAddress.includes('@') ? abhaAddress : `${abhaAddress}@${this.settings.addressSuffix}`;
    const updated = await this.prisma.abhaSession.update({
      where: { id }, data: { profileEnc: this.crypto.encryptJson({ ...this.profileOf(s)!, abhaAddress: full }) },
    });
    // If the patient was linked before choosing an address, record it on the patient too.
    if (updated.patientId) await this.prisma.$transaction((tx) => this.setAddress(tx, updated.tenantId, updated.patientId!, full, true, updated.environment));
    await this.record(user, meta, 'abha.address.create', id);
    return this.view(updated);
  }

  // ---- authentication ------------------------------------------------------------------------

  /** Which login methods ABDM offers for an address. The screen must show only these. */
  async searchAddress(user: AuthUser, meta: RequestMeta, facilityId: string, abhaAddress: string) {
    this.settings.assertEnabled();
    const facility = await requireFacility(this.prisma, user, facilityId);
    const res = await this.client.searchAddress(this.ctx(user, facility.id, meta), abhaAddress.trim().toLowerCase());
    const offered = res.authMethods ?? [];
    const blocked = new Set(res.blockedAuthMethods ?? []);
    const supported: [string, LoginMethod][] = [['MOBILE_OTP', 'ADDRESS_MOBILE_OTP'], ['AADHAAR_OTP', 'ADDRESS_AADHAAR_OTP']];
    return {
      abhaAddress: res.abhaAddress ?? abhaAddress,
      status: res.status ?? null,
      methods: supported.filter(([m]) => offered.includes(m) && !blocked.has(m)).map(([, ours]) => ours),
    };
  }

  /** Step one of finding an ABHA by mobile: list the accounts so the person picks one before any OTP is sent. */
  async searchByMobile(user: AuthUser, meta: RequestMeta, facilityId: string, mobile: string) {
    this.settings.assertEnabled();
    const facility = await requireFacility(this.prisma, user, facilityId);
    let res: unknown;
    try {
      res = await this.client.searchByMobile(this.ctx(user, facility.id, meta), mobile);
    } catch (e) {
      if (e instanceof AbdmException && e.kind === 'NOT_FOUND') throw new AbdmException('NOT_FOUND', NO_ABHA_ON_MOBILE, e.abdmCode);
      throw e;
    }
    // The published response is a one-element array holding the transaction id and the accounts.
    const first = (Array.isArray(res) ? res[0] : res) as { txnId?: string; ABHA?: Record<string, unknown>[] } | undefined;
    const accounts = (first?.ABHA ?? [])
      .filter((a) => Number.isInteger(Number(a.index)) && typeof a.ABHANumber === 'string')
      .map((a) => ({
        index: Number(a.index), abhaNumberMasked: String(a.ABHANumber), name: String(a.name ?? ''),
        gender: typeof a.gender === 'string' ? a.gender : null, kycVerified: String(a.kycVerified) === 'true',
      }));
    if (!first?.txnId || !accounts.length) throw new AbdmException('NOT_FOUND', NO_ABHA_ON_MOBILE);
    const state: SearchState = { searchTxnId: first.txnId, accounts };
    const session = await this.prisma.abhaSession.create({
      data: {
        tenantId: facility.tenantId, facilityId: facility.id, createdById: user.id, purpose: 'VERIFY', method: 'MOBILE_SEARCH_OTP',
        environment: this.settings.mode, txnId: first.txnId, otpSentAt: new Date(0),
        expiresAt: new Date(this.now().getTime() + OTP_WINDOW_MS), identifierEnc: this.crypto.encryptJson(state),
      },
    });
    await this.record(user, meta, 'abha.find.search', session.id, { accounts: accounts.length });
    return this.view(session);
  }

  /** Step two: send the OTP to the chosen account only. The choice cannot be changed afterwards. */
  async chooseAccount(user: AuthUser, meta: RequestMeta, id: string, index: number) {
    const s = await this.pending(user, id, 'VERIFY');
    if (s.method !== 'MOBILE_SEARCH_OTP') throw new NotFoundException('ABHA session not found');
    const state = this.crypto.decryptJson<SearchState>(s.identifierEnc!);
    if (state.chosen !== undefined) throw conflict('ALREADY_CHOSEN', 'An OTP was already sent for the chosen profile; resend it or start again');
    if (!state.accounts.some((a) => a.index === index)) throw new BadRequestException('Choose one of the listed ABHA profiles');
    const sent = await this.client.loginRequestOtp(this.ctx(user, s.facilityId, meta), 'MOBILE_SEARCH_OTP', String(index), state.searchTxnId);
    const now = this.now();
    const updated = await this.prisma.abhaSession.update({
      where: { id },
      data: {
        txnId: sent.txnId ?? s.txnId, message: sent.message, otpSentAt: now, expiresAt: new Date(now.getTime() + OTP_WINDOW_MS),
        identifierEnc: this.crypto.encryptJson({ ...state, chosen: index }),
      },
    });
    await this.record(user, meta, 'abha.verify.otp-requested', id, { method: 'MOBILE_SEARCH_OTP' });
    return this.view(updated);
  }

  async startVerification(
    user: AuthUser, meta: RequestMeta,
    input: { facilityId: string; method: LoginMethod; abhaNumber?: string; abhaAddress?: string; aadhaar?: string; mobile?: string },
  ) {
    this.settings.assertEnabled();
    const facility = await requireFacility(this.prisma, user, input.facilityId);
    const identifier = this.identifierFor(input.method, input);
    const sent = await this.client.loginRequestOtp(this.ctx(user, facility.id, meta), input.method, identifier);
    // An Aadhaar number is used for this call only and never stored.
    const keep = input.method === 'AADHAAR_NUMBER_OTP' ? undefined : identifier;
    const session = await this.createSession(user, facility.id, 'VERIFY', input.method, sent, keep);
    await this.record(user, meta, 'abha.verify.otp-requested', session.id, { method: input.method });
    return this.view(session);
  }

  async resendVerificationOtp(user: AuthUser, meta: RequestMeta, id: string, aadhaar?: string) {
    const s = await this.pending(user, id, 'VERIFY');
    const method = s.method as LoginMethod;
    if (this.transferState(s)) throw new BadRequestException('The OTP was already verified; choose the ABHA to open');
    let identifier: string;
    let searchTxnId: string | undefined;
    if (method === 'AADHAAR_NUMBER_OTP') identifier = this.identifierFor(method, { aadhaar });
    else if (method === 'MOBILE_SEARCH_OTP') {
      const state = this.crypto.decryptJson<SearchState>(s.identifierEnc!);
      if (state.chosen === undefined) throw new BadRequestException('Choose a profile first');
      identifier = String(state.chosen);
      searchTxnId = state.searchTxnId;
    } else identifier = this.crypto.decrypt(s.identifierEnc!);
    this.assertMayResend(s);
    const sent = await this.client.loginRequestOtp(this.ctx(user, s.facilityId, meta), method, identifier, searchTxnId);
    return this.view(await this.afterResend(s, sent));
  }

  async confirmVerification(user: AuthUser, meta: RequestMeta, id: string, otp: string) {
    const s = await this.pending(user, id, 'VERIFY');
    const ctx = this.ctx(user, s.facilityId, meta);
    const method = s.method as LoginMethod;
    if (method === 'MOBILE_SEARCH_OTP' && this.crypto.decryptJson<SearchState>(s.identifierEnc!).chosen === undefined) {
      throw new BadRequestException('Choose a profile first');
    }
    const res = await this.attempt(user, meta, s, () => this.client.loginVerify(ctx, method, s.txnId!, otp));

    // A mobile number login returns a short-lived token and every ABHA on the mobile: the person picks one next.
    if (method === 'MOBILE_NUMBER_OTP') return this.afterMobileOtp(user, meta, s, res);

    // Verified only on ABDM's explicit success, with a user token and the account we asked about.
    const accounts: Record<string, any>[] = (isAddressMethod(method) ? res.users : res.accounts) ?? [];
    const account = this.askedAccount(s, accounts);
    let token: string = res.tokens?.token ?? res.token;
    let expiresIn: number | undefined = res.tokens?.expiresIn ?? res.expiresIn;
    if (String(res.authResult ?? '').toLowerCase() !== 'success' || !token || !account) {
      throw await this.fail(user, meta, s, new AbdmException('REJECTED', res.message ?? 'Verification failed'));
    }
    // A verification that carries a refreshToken already returned the final user token. One without it is a short-lived transfer
    // token that must be exchanged for the chosen ABHA. If ABDM refuses the exchange as not needed, the token was already final.
    if (!isAddressMethod(method) && method !== 'AADHAAR_NUMBER_OTP' && !(res.tokens?.refreshToken ?? res.refreshToken) && account.ABHANumber) {
      try {
        const ex = await this.client.loginVerifyUser(ctx, token, String(account.ABHANumber), String(res.txnId ?? s.txnId));
        token = ex.token ?? ex.tokens?.token ?? token;
        expiresIn = ex.expiresIn ?? ex.tokens?.expiresIn ?? expiresIn;
      } catch (e) {
        if (!(e instanceof AbdmException && /t-?token/i.test(e.message))) throw e;
      }
    }

    const profile = await this.fullProfile(ctx, method, token, toProfile(account));
    const done = await this.succeed(s, { profile, token, expiresIn, txnId: res.txnId ?? s.txnId, message: res.message });
    await this.record(user, meta, 'abha.verify.complete', id, { method });
    return this.view(done);
  }

  /** The OTP of a mobile number login was right: keep the transfer token and the ABHAs, and ask which one to open. */
  private async afterMobileOtp(user: AuthUser, meta: RequestMeta, s: AbhaSession, res: Record<string, any>) {
    const list: Record<string, any>[] = Array.isArray(res.accounts) ? res.accounts : [];
    const tToken: string | undefined = res.token ?? res.tokens?.token;
    if (String(res.authResult ?? '').toLowerCase() !== 'success' || !tToken || !list.length) {
      throw await this.fail(user, meta, s, new AbdmException('REJECTED', res.message ?? 'Verification failed'));
    }
    const state: TransferState = {
      kind: 'TRANSFER', tToken, tTxnId: String(res.txnId ?? s.txnId),
      accounts: list.map((a, index) => {
        const { profilePhoto: _photo, ...raw } = a;
        return {
          index, abhaNumberMasked: maskAbhaNumber(String(a.ABHANumber ?? a.abhaNumber ?? '')), name: String(a.name ?? ''),
          gender: typeof a.gender === 'string' ? a.gender : null,
          kycVerified: String(a.kycVerified) === 'true' || /^verified$/i.test(String(a.verifiedStatus ?? '')), raw,
        };
      }),
    };
    const now = this.now();
    // The transfer token is short lived (the published example is 300 seconds).
    const updated = await this.prisma.abhaSession.update({
      where: { id: s.id },
      data: { identifierEnc: this.crypto.encrypt(JSON.stringify(state)), message: res.message, expiresAt: new Date(now.getTime() + Math.min(Number(res.expiresIn) || 300, 600) * 1000) },
    });
    await this.record(user, meta, 'abha.verify.otp-verified', s.id, { method: 'MOBILE_NUMBER_OTP', accounts: list.length });
    return this.view(updated);
  }

  /** Opens the chosen ABHA of a mobile number login: exchanges the transfer token for that ABHA's user token. */
  async selectAccount(user: AuthUser, meta: RequestMeta, id: string, index: number) {
    const s = await this.pending(user, id, 'VERIFY');
    if (s.method !== 'MOBILE_NUMBER_OTP') throw new NotFoundException('ABHA session not found');
    const state = this.transferState(s);
    if (!state) throw new BadRequestException('Verify the OTP first');
    const account = state.accounts.find((a) => a.index === index);
    if (!account) throw new BadRequestException('Choose one of the listed ABHA profiles');
    const ctx = this.ctx(user, s.facilityId, meta);
    const abhaNumber = String(account.raw.ABHANumber ?? account.raw.abhaNumber ?? '');
    let ex: Record<string, any>;
    try {
      ex = await this.client.loginVerifyUser(ctx, state.tToken, abhaNumber, state.tTxnId);
    } catch (e) {
      if (e instanceof AbdmException && (e.kind === 'REJECTED' || e.kind === 'NOT_FOUND')) {
        await this.fail(user, meta, s, e);
        if (/t-?token/i.test(e.message)) throw new AbdmException('TXN_EXPIRED', 'The verification expired; verify the OTP again', e.abdmCode);
      }
      throw e;
    }
    const token: string | undefined = ex.token ?? ex.tokens?.token;
    if (!token) throw await this.fail(user, meta, s, new AbdmException('REJECTED', 'ABDM did not issue a user token'));
    const profile = await this.fullProfile(ctx, s.method, token, toProfile(account.raw));
    const done = await this.succeed(s, { profile, token, expiresIn: ex.expiresIn ?? ex.tokens?.expiresIn, txnId: state.tTxnId, message: s.message ?? undefined });
    // The other ABHAs on this mobile belong to other people: nothing of them is kept.
    await this.prisma.abhaSession.update({ where: { id: s.id }, data: { identifierEnc: null } });
    await this.record(user, meta, 'abha.verify.complete', id, { method: s.method });
    return this.view(done);
  }

  private transferState(s: AbhaSession): TransferState | null {
    if (s.method !== 'MOBILE_NUMBER_OTP' || !s.identifierEnc) return null;
    const raw = this.crypto.decrypt(s.identifierEnc);
    return raw.startsWith('{"kind":"TRANSFER"') ? (JSON.parse(raw) as TransferState) : null;
  }

  // ---- session views -------------------------------------------------------------------------

  async get(user: AuthUser, id: string) {
    return this.view(await this.own(user, id));
  }

  async card(user: AuthUser, meta: RequestMeta, id: string) {
    const s = await this.completed(user, id);
    if (!s.userTokenEnc || !s.tokenExpiresAt || s.tokenExpiresAt <= this.now()) {
      throw new AbdmException('TXN_EXPIRED', 'The ABHA session has expired; verify the ABHA again to download the card');
    }
    const card = await this.client.card(this.ctx(user, s.facilityId, meta), s.method, this.crypto.decrypt(s.userTokenEnc));
    await this.record(user, meta, 'abha.card.download', id);
    return card;
  }

  /** The ABHA QR code, as ABDM returns it. Not published for an ABHA address login. */
  async qr(user: AuthUser, meta: RequestMeta, id: string) {
    const s = await this.completed(user, id);
    if (isAddressMethod(s.method)) throw new BadRequestException('The QR code is not available after an ABHA address login. Verify the ABHA by its number first.');
    if (!s.userTokenEnc || !s.tokenExpiresAt || s.tokenExpiresAt <= this.now()) {
      throw new AbdmException('TXN_EXPIRED', 'The ABHA session has expired; verify the ABHA again to show the QR code');
    }
    const qr = await this.client.qrCode(this.ctx(user, s.facilityId, meta), this.crypto.decrypt(s.userTokenEnc));
    await this.record(user, meta, 'abha.qr.view', id);
    return qr;
  }

  // ---- linking -------------------------------------------------------------------------------

  async link(user: AuthUser, meta: RequestMeta, patientId: string, sessionId: string, confirmMismatch = false) {
    const tenantId = tenantOf(user);
    const s = await this.completed(user, sessionId);
    if (!s.verifiedAt || this.now().getTime() - s.verifiedAt.getTime() > LINK_WINDOW_MS) {
      throw new AbdmException('TXN_EXPIRED', 'This verification is too old to link; verify the ABHA again');
    }
    if (s.patientId && s.patientId !== patientId) throw conflict('SESSION_USED', 'This verification was already used for another patient');
    const patient = await this.prisma.patient.findFirst({ where: { id: patientId, tenantId, deletedAt: null } });
    if (!patient) throw notFound('Patient');

    const profile = this.profileOf(s)!;
    const dob = patient.dateOfBirth.toISOString().slice(0, 10);
    const nameDiffers = !!profile.fullName && normalizeName(profile.fullName) !== patient.fullNameNormalized;
    const dobDiffers = !!profile.dateOfBirth && !patient.dobEstimated && profile.dateOfBirth !== dob;
    if (nameDiffers && dobDiffers && !confirmMismatch) {
      throw conflict('PROFILE_MISMATCH', 'Both name and date of birth differ from this patient record. Check that this is the same person.');
    }

    const numberHash = profile.abhaNumber ? this.crypto.index(profile.abhaNumber) : null;
    try {
      await this.prisma.$transaction(async (tx) => {
        const current = await tx.patientAbha.findUnique({ where: { patientId } });
        if (current?.abhaNumberHash && numberHash && current.abhaNumberHash !== numberHash) {
          throw conflict('ABHA_ALREADY_LINKED', 'This patient is already linked to a different ABHA number');
        }
        const owner = numberHash ? await tx.patientAbha.findFirst({ where: { tenantId, abhaNumberHash: numberHash, NOT: { patientId } } }) : null;
        if (owner) throw conflict('ABHA_IN_USE', 'This ABHA number is already linked to another patient', { candidates: [{ id: owner.patientId }] });

        const data = {
          abhaNumberEnc: profile.abhaNumber ? this.crypto.encrypt(profile.abhaNumber) : current?.abhaNumberEnc,
          abhaNumberHash: numberHash ?? current?.abhaNumberHash,
          status: 'VERIFIED' as const, environment: s.environment, method: s.method, kycVerified: profile.kycVerified,
          verifiedAt: s.verifiedAt, sessionId: s.id, linkedById: user.id,
        };
        await tx.patientAbha.upsert({ where: { patientId }, create: { tenantId, patientId, ...data }, update: data });
        if (profile.abhaAddress) await this.setAddress(tx, tenantId, patientId, profile.abhaAddress, true, s.environment);
        const claimed = await tx.abhaSession.updateMany({ where: { id: s.id, OR: [{ patientId: null }, { patientId }] }, data: { patientId } });
        if (claimed.count !== 1) throw conflict('SESSION_USED', 'This verification was already used for another patient');
        // Visits that already have records can now be linked with ABDM.
        await this.jobs.enqueue('abdm.link-patient', { patientId }, { tx });
      });
    } catch (e) {
      if (isUnique(e)) throw conflict('ABHA_IN_USE', 'This ABHA number or address is already linked to another patient');
      throw e;
    }
    await this.audit.record(
      { action: 'patient.abha.link', resourceType: 'Patient', resourceId: patientId, tenantId, userId: user.id, metadata: { method: s.method, environment: s.environment, mismatchConfirmed: confirmMismatch } },
      meta,
    );
    return this.patientAbha(user, patientId);
  }

  /** Makes an address the patient's active preferred one, keeping the earlier ones as history. */
  async setAddress(tx: Prisma.TransactionClient, tenantId: string, patientId: string, address: string, verified: boolean, environment: string) {
    const addressHash = this.crypto.index(address);
    const active = await tx.patientAbhaAddress.findFirst({ where: { tenantId, addressHash, unlinkedAt: null } });
    if (active && active.patientId !== patientId) throw conflict('ABHA_IN_USE', 'This ABHA address is already linked to another patient');
    await tx.patientAbhaAddress.updateMany({ where: { tenantId, patientId, preferred: true }, data: { preferred: false } });
    if (active) {
      await tx.patientAbhaAddress.update({ where: { id: active.id }, data: { preferred: true, ...(verified ? { verified: true, environment } : {}) } });
    } else {
      await tx.patientAbhaAddress.create({
        data: { tenantId, patientId, addressEnc: this.crypto.encrypt(address), addressHash, verified, environment, linkedAt: this.now() },
      });
    }
  }

  async patientAbha(user: AuthUser, patientId: string) {
    const tenantId = tenantOf(user);
    const patient = await this.prisma.patient.findFirst({ where: { id: patientId, tenantId, deletedAt: null }, select: { id: true } });
    if (!patient) throw notFound('Patient');
    const [link, addresses, latest] = await Promise.all([
      this.prisma.patientAbha.findUnique({ where: { patientId } }),
      this.prisma.patientAbhaAddress.findMany({ where: { tenantId, patientId }, orderBy: { linkedAt: 'desc' } }),
      this.prisma.abhaSession.findFirst({ where: { tenantId, patientId }, orderBy: { createdAt: 'desc' } }),
    ]);
    return {
      linked: !!link,
      status: link?.status ?? null,
      environment: link?.environment ?? null,
      simulated: link?.environment === 'mock',
      abhaNumber: link?.abhaNumberEnc ? this.crypto.decrypt(link.abhaNumberEnc) : null,
      method: link?.method ?? null,
      kycVerified: link?.kycVerified ?? null,
      verifiedAt: link?.verifiedAt ?? null,
      transactionReference: latest?.txnId ?? null,
      addresses: addresses.map((a) => ({
        abhaAddress: this.crypto.decrypt(a.addressEnc), preferred: a.preferred, verified: a.verified,
        linkedAt: a.linkedAt, unlinkedAt: a.unlinkedAt,
      })),
    };
  }

  // ---- internals -----------------------------------------------------------------------------

  /** The returned account that matches what was asked for, so another ABHA is never opened by mistake. */
  private askedAccount(s: AbhaSession, accounts: Record<string, any>[]) {
    // One Aadhaar number holds one ABHA.
    if (s.method === 'AADHAAR_NUMBER_OTP') return accounts.length === 1 ? accounts[0] : undefined;
    if (s.method === 'MOBILE_SEARCH_OTP') {
      const state = this.crypto.decryptJson<SearchState>(s.identifierEnc!);
      // The search shows only the last digits of each number.
      const tail = /\d+$/.exec(state.accounts.find((a) => a.index === state.chosen)?.abhaNumberMasked ?? '')?.[0];
      return tail ? accounts.find((a) => String(a.ABHANumber ?? '').endsWith(tail)) : undefined;
    }
    const identifier = this.crypto.decrypt(s.identifierEnc!).toLowerCase();
    const field = isAddressMethod(s.method) ? 'abhaAddress' : 'ABHANumber';
    return accounts.find((a) => String(a[field] ?? '').toLowerCase() === identifier);
  }

  private identifierFor(method: LoginMethod, input: { abhaNumber?: string; abhaAddress?: string; aadhaar?: string; mobile?: string }): string {
    if (method === 'MOBILE_NUMBER_OTP') {
      if (!input.mobile || !/^[6-9]\d{9}$/.test(input.mobile)) throw new BadRequestException('Please enter a valid mobile number.');
      return input.mobile;
    }
    if (method === 'AADHAAR_NUMBER_OTP') {
      if (!isValidAadhaar(input.aadhaar)) throw new BadRequestException(AADHAAR_INVALID_MESSAGE);
      return input.aadhaar;
    }
    if (isAddressMethod(method)) {
      const address = input.abhaAddress?.trim().toLowerCase();
      if (!address || !/^[a-z0-9._]+@[a-z]+$/.test(address)) throw new BadRequestException('Enter a full ABHA address, for example name@' + this.settings.addressSuffix);
      return address;
    }
    const number = input.abhaNumber ? formatAbhaNumber(input.abhaNumber) : null;
    if (!number) throw new BadRequestException('ABHA number must be 14 digits');
    return number;
  }

  private createSession(
    user: AuthUser, facilityId: string, purpose: 'ENROL' | 'VERIFY', method: string,
    sent: { txnId?: string; message?: string }, identifier?: string, consent?: Prisma.InputJsonValue,
  ) {
    if (!sent.txnId) throw new AbdmException('REJECTED', sent.message ?? 'ABDM did not start a transaction');
    const now = this.now();
    return this.prisma.abhaSession.create({
      data: {
        tenantId: tenantOf(user), facilityId, createdById: user.id, purpose, method, environment: this.settings.mode,
        txnId: sent.txnId, message: sent.message, otpSentAt: now, expiresAt: new Date(now.getTime() + OTP_WINDOW_MS),
        identifierEnc: identifier ? this.crypto.encrypt(identifier) : null, consent,
      },
    });
  }

  private assertMayResend(s: AbhaSession) {
    const since = this.now().getTime() - s.otpSentAt.getTime();
    if (s.resendCount >= MAX_RESENDS && since < RESEND_BLOCK_MS) {
      throw new HttpException({ message: 'Maximum OTP resend attempts reached. Please try again after 30 mins', code: 'OTP_RESEND_LIMIT' }, 429);
    }
    if (s.resendCount >= MAX_RESENDS) throw new AbdmException('TXN_EXPIRED', 'This request has expired; start again');
    if (since < RESEND_AFTER_MS) {
      throw new HttpException({ message: `Wait ${Math.ceil((RESEND_AFTER_MS - since) / 1000)} seconds before resending the OTP`, code: 'OTP_RESEND_TOO_SOON' }, 429);
    }
  }

  private afterResend(s: AbhaSession, sent: { txnId?: string; message?: string }) {
    const now = this.now();
    return this.prisma.abhaSession.update({
      where: { id: s.id },
      data: {
        txnId: sent.txnId ?? s.txnId, message: sent.message, otpSentAt: now, attempts: 0,
        resendCount: { increment: 1 }, expiresAt: new Date(now.getTime() + OTP_WINDOW_MS),
      },
    });
  }

  /** Counts the attempt first, so parallel guesses cannot exceed the limit. A wrong OTP keeps the transaction. */
  private async attempt<T>(user: AuthUser, meta: RequestMeta, s: AbhaSession, call: () => Promise<T>): Promise<T> {
    const claimed = await this.prisma.abhaSession.updateMany({
      where: { id: s.id, status: 'PENDING', attempts: { lt: MAX_ATTEMPTS } }, data: { attempts: { increment: 1 } },
    });
    if (claimed.count !== 1) throw await this.fail(user, meta, s, new AbdmException('REJECTED', 'Too many OTP attempts; start again'));
    try {
      return await call();
    } catch (e) {
      if (e instanceof AbdmException && (e.kind === 'NOT_FOUND' || e.kind === 'REJECTED')) await this.fail(user, meta, s, e);
      if (e instanceof AbdmException && e.kind === 'TXN_EXPIRED') await this.prisma.abhaSession.update({ where: { id: s.id }, data: { status: 'EXPIRED' } });
      throw e;
    }
  }

  private async fail<E extends AbdmException>(user: AuthUser, meta: RequestMeta, s: AbhaSession, error: E): Promise<E> {
    await this.prisma.abhaSession.update({ where: { id: s.id }, data: { status: 'FAILED', failureCode: error.abdmCode ?? error.kind } });
    await this.record(user, meta, 'abha.session.failed', s.id, { code: error.abdmCode ?? error.kind });
    return error;
  }

  private succeed(s: AbhaSession, r: { profile: AbhaProfile; token: string; expiresIn?: number; txnId: string | null; message?: string; isNew?: boolean }) {
    const now = this.now();
    return this.prisma.abhaSession.update({
      where: { id: s.id },
      data: {
        status: 'VERIFIED', verifiedAt: now, txnId: r.txnId, message: r.message, isNew: r.isNew,
        profileEnc: this.crypto.encryptJson(r.profile), userTokenEnc: this.crypto.encrypt(r.token),
        tokenExpiresAt: new Date(now.getTime() + (r.expiresIn ?? 1800) * 1000),
      },
    });
  }

  /** The profile call enriches what verification returned; if it fails, the verification still stands. */
  private async fullProfile(
    ctx: CallContext, method: string, token: string, base: AbhaProfile, raw?: { mobile?: unknown },
  ): Promise<AbhaProfile> {
    try {
      const fetched = await this.client.profile(ctx, method, token);
      // The mobile as ABDM sent it, masked or not: the stored profile keeps only an unmasked one.
      if (raw) raw.mobile = fetched.mobile;
      const full = toProfile(fetched);
      const merged = { ...base };
      for (const [k, v] of Object.entries(full)) if (v !== null) (merged as Record<string, unknown>)[k] = v;
      // The identifiers that were authenticated win over anything the profile call says.
      merged.abhaNumber = base.abhaNumber ?? full.abhaNumber;
      return merged;
    } catch (e) {
      if (e instanceof AbdmException) return base;
      throw e;
    }
  }

  private profileOf(s: AbhaSession): AbhaProfile | null {
    return s.profileEnc ? this.crypto.decryptJson<AbhaProfile>(s.profileEnc) : null;
  }

  /** Sessions are private to the staff member who started them. */
  private async own(user: AuthUser, id: string) {
    this.settings.assertEnabled();
    const s = await this.prisma.abhaSession.findFirst({ where: { id, tenantId: tenantOf(user), createdById: user.id } });
    if (!s || s.environment !== this.settings.mode) throw new NotFoundException('ABHA session not found');
    await requireFacility(this.prisma, user, s.facilityId);
    if (s.status === 'PENDING' && s.expiresAt <= this.now()) {
      return this.prisma.abhaSession.update({ where: { id }, data: { status: 'EXPIRED' } });
    }
    return s;
  }

  private async pending(user: AuthUser, id: string, purpose: 'ENROL' | 'VERIFY') {
    const s = await this.own(user, id);
    if (s.purpose !== purpose) throw new NotFoundException('ABHA session not found');
    if (s.status === 'EXPIRED') throw new AbdmException('TXN_EXPIRED', 'This request has expired; start again');
    if (s.status !== 'PENDING') throw conflict('SESSION_NOT_PENDING', `This request is already ${s.status.toLowerCase()}`);
    return s;
  }

  private async verified(user: AuthUser, id: string, purpose?: 'ENROL' | 'VERIFY') {
    const s = await this.own(user, id);
    if (purpose && s.purpose !== purpose) throw new NotFoundException('ABHA session not found');
    if (s.status !== 'VERIFIED') throw conflict('NOT_VERIFIED', 'The ABHA has not been verified');
    return s;
  }

  /** Verified, and with no communication mobile still waiting for its OTP. */
  private async completed(user: AuthUser, id: string, purpose?: 'ENROL' | 'VERIFY') {
    const s = await this.verified(user, id, purpose);
    if (s.mobileRequired) throw conflict('MOBILE_NOT_VERIFIED', 'Verify the communication mobile number with its OTP first');
    return s;
  }

  private async view(s: AbhaSession) {
    const profile = s.status === 'VERIFIED' ? this.profileOf(s) : null;
    return {
      id: s.id,
      purpose: s.purpose,
      method: s.method,
      status: s.status,
      environment: s.environment,
      simulated: s.environment === 'mock',
      message: s.message,
      transactionReference: s.txnId,
      expiresAt: s.expiresAt,
      verifiedAt: s.verifiedAt,
      resendAvailableAt: new Date(s.otpSentAt.getTime() + RESEND_AFTER_MS),
      resendsLeft: Math.max(0, MAX_RESENDS - s.resendCount),
      isNew: s.isNew,
      patientId: s.patientId,
      mobileVerificationRequired: s.mobileRequired,
      pendingMobile: s.mobileRequired && s.mobileEnc ? this.crypto.decrypt(s.mobileEnc) : null,
      canUpdateMobile: this.canUpdateMobile(s),
      // The address the face authentication QR code carries: the patient health record app, with the transaction id.
      faceAuthQrUrl: s.method === 'FACE_AUTH' && s.status === 'PENDING' && s.txnId ? `${this.settings.phrUrl}/face-auth?txnId=${encodeURIComponent(s.txnId)}` : null,
      profile,
      ...this.searchView(s),
      ...(profile ? await this.matches(s.tenantId, profile) : { existingPatient: null, candidates: [] }),
    };
  }

  private searchView(s: AbhaSession) {
    const transfer = s.status === 'PENDING' ? this.transferState(s) : null;
    if (transfer) {
      return { choices: transfer.accounts.map(({ raw: _raw, ...a }) => a), chosenIndex: null, accountSelection: true };
    }
    if (s.method !== 'MOBILE_SEARCH_OTP' || s.status !== 'PENDING') return { choices: null, chosenIndex: null, accountSelection: false };
    const state = this.crypto.decryptJson<SearchState>(s.identifierEnc!);
    return { choices: state.accounts, chosenIndex: state.chosen ?? null, accountSelection: false };
  }

  /** Who in this hospital already holds the ABHA, or looks like the same person. */
  private async matches(tenantId: string, p: AbhaProfile) {
    const select = { id: true, uhid: true, fullName: true } as const;
    const link = p.abhaNumber
      ? await this.prisma.patientAbha.findFirst({ where: { tenantId, abhaNumberHash: this.crypto.index(p.abhaNumber) } })
      : null;
    const address = !link && p.abhaAddress
      ? await this.prisma.patientAbhaAddress.findFirst({ where: { tenantId, addressHash: this.crypto.index(p.abhaAddress), unlinkedAt: null } })
      : null;
    const ownerId = link?.patientId ?? address?.patientId;
    if (ownerId) {
      // The full demographics feed the side-by-side comparison for an already linked ABHA.
      const found = await this.prisma.patient.findFirst({
        where: { id: ownerId, tenantId, deletedAt: null },
        select: { ...select, gender: true, dateOfBirth: true, phone: true, address: true },
      });
      const existingPatient = found ? { ...found, dateOfBirth: found.dateOfBirth.toISOString().slice(0, 10) } : null;
      return { existingPatient, candidates: [] };
    }
    const or = patientMatchWhere({ fullName: p.fullName, dateOfBirth: p.dateOfBirth, phone: p.mobile, gender: p.gender });
    const candidates = or.length ? await this.prisma.patient.findMany({ where: { tenantId, deletedAt: null, OR: or }, select, take: 5 }) : [];
    return { existingPatient: null, candidates };
  }
}
