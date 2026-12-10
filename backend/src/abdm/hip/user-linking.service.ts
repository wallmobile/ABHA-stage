import { BadRequestException, Inject, Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
import { randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { AuditService } from '../../audit/audit.service';
import { CLOCK, type Clock } from '../../common/clock';
import type { CareContext, HiecmOperation, HiType, InboundKind, InboundRequest, Prisma } from '../../generated/prisma/client';
import { JobsService } from '../../jobs/jobs.service';
import { PrismaService } from '../../prisma/prisma.service';
import { AbdmClient } from '../client/abdm-client';
import { AbdmException } from '../client/errors';
import { FieldCrypto } from '../crypto';
import { AbdmSettings } from '../settings';
import { groupForLinking, nextLinkStatus, type LinkEvent } from './care-contexts';
import { SHAREABLE } from './care-contexts.service';
import { genderOf, matchCandidates, mobile10 } from './discovery';
import { OTP_SENDER, type OtpSender } from './otp-sender';

export const INBOUND_JOB = 'abdm.inbound';
const MAX_CLOCK_SKEW_MS = 15 * 60_000;
const OTP_LIFE_MS = 10 * 60_000;
const MAX_OTP_ATTEMPTS = 5;
/**
 * OTP sessions one patient may be sent. NHA publishes no way to verify that a callback really comes from ABDM, so anyone
 * who can reach the callback address could otherwise start session after session: five guesses each, and an SMS to the
 * patient every time. 3 an hour and 10 a day keep a blind guess at 6 digits below 1 in 20,000 per day.
 */
const MAX_OTP_SESSIONS_PER_HOUR = 3;
const MAX_OTP_SESSIONS_PER_DAY = 10;
const OPEN: CareContext['linkStatus'][] = ['NOT_LINKED', 'FAILED', 'EXPIRED'];

export type InboundRoute = 'hip/patient/care-context/discover' | 'hip/link/care-context/init' | 'hip/link/care-context/confirm';
const KINDS: Record<InboundRoute, InboundKind> = {
  'hip/patient/care-context/discover': 'DISCOVER',
  'hip/link/care-context/init': 'LINK_INIT',
  'hip/link/care-context/confirm': 'LINK_CONFIRM',
};
const ANSWERS: Record<'DISCOVER' | 'LINK_INIT' | 'LINK_CONFIRM', { op: HiecmOperation; path: string }> = {
  DISCOVER: { op: 'ON_DISCOVER', path: '/api/hiecm/user-initiated-linking/v3/patient/care-context/on-discover' },
  LINK_INIT: { op: 'ON_INIT', path: '/api/hiecm/user-initiated-linking/v3/link/care-context/on-init' },
  LINK_CONFIRM: { op: 'ON_CONFIRM', path: '/api/hiecm/user-initiated-linking/v3/link/care-context/on-confirm' },
};

/** Our own codes for answers the specification gives no code for. Never presented as ABDM codes. */
const HIP_CODE = {
  noMatch: 'HIP-NO-MATCH',
  ambiguous: 'HIP-AMBIGUOUS-MATCH',
  noRecords: 'HIP-NO-RECORDS',
  unknownTxn: 'HIP-UNKNOWN-TRANSACTION',
  otpUnavailable: 'HIP-OTP-UNAVAILABLE',
  otpRateLimited: 'HIP-OTP-RATE-LIMITED',
  otpInvalid: 'HIP-OTP-INVALID',
  otpExpired: 'HIP-OTP-EXPIRED',
  tooManyAttempts: 'HIP-OTP-ATTEMPTS',
  unknownLink: 'HIP-UNKNOWN-LINK',
};
/** Documented by the specification on link init: the care context is already linked. */
const ALREADY_LINKED = 'ABDM-1056';

interface Headers { authorization?: string; requestId?: string; hipId?: string; timestamp?: string; headerNames: string[]; correlationId?: string }
type Answer = { body: Record<string, unknown>; outcome: string; patientId?: string; careContextIds?: string[]; after?: (ok: boolean) => Promise<void> };
type Any = Record<string, any>;

/**
 * User-initiated linking (NHA M2): the patient finds this facility in their PHR app (discover), picks visits
 * (link init), and confirms with an OTP this HIP sends (link confirm).
 *
 * Each request is checked (bearer token, REQUEST-ID, recent TIMESTAMP, an X-HIP-ID we serve), stored whole and
 * encrypted, acknowledged at once, and answered from the job queue with response.requestId set to its REQUEST-ID.
 * The payloads are not fully published: only fields the NHA test pack names are read, and the rest is kept.
 */
@Injectable()
export class UserLinkingService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly client: AbdmClient,
    private readonly settings: AbdmSettings,
    private readonly crypto: FieldCrypto,
    private readonly jobs: JobsService,
    private readonly audit: AuditService,
    @Inject(OTP_SENDER) private readonly otp: OtpSender,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  onModuleInit() {
    this.jobs.register(INBOUND_JOB, ({ inboundId }) => this.process(inboundId));
  }

  /** Checks and stores a request from ABDM, then returns so ABDM gets its acknowledgement at once. */
  async receive(route: InboundRoute, h: Headers, body: unknown) {
    this.settings.assertEnabled();
    const started = Date.now();
    const log = (errorCode?: string, hip?: { facilityId: string; tenantId: string }) =>
      this.prisma.abdmLog.create({
        data: {
          direction: 'IN', operation: `m2.inbound.${route}`, environment: this.settings.mode, requestId: h.requestId ?? 'none', correlationId: h.correlationId,
          tenantId: hip?.tenantId, facilityId: hip?.facilityId, httpStatus: errorCode ? 400 : 202, errorCode, durationMs: Date.now() - started,
        },
      });
    if (!/^Bearer \S+/i.test(h.authorization ?? '')) { await log('NO_TOKEN'); throw new BadRequestException('Missing bearer token'); }
    if (!h.requestId || !/^[\w-]{8,80}$/.test(h.requestId)) { await log('NO_REQUEST_ID'); throw new BadRequestException('Missing REQUEST-ID'); }
    const sentAt = Date.parse(h.timestamp ?? '');
    if (Number.isNaN(sentAt) || Math.abs(this.clock.now().getTime() - sentAt) > MAX_CLOCK_SKEW_MS) {
      await log('BAD_TIMESTAMP');
      throw new BadRequestException('TIMESTAMP is missing or outside the accepted window');
    }
    const hip = h.hipId ? await this.prisma.abdmFacility.findFirst({ where: { hipId: h.hipId, isActive: true } }) : null;
    if (!hip) { await log('UNKNOWN_FACILITY'); throw new NotFoundException('Facility not served'); }
    if (!body || typeof body !== 'object') { await log('INVALID_BODY', hip); throw new BadRequestException('Invalid body'); }

    const transactionId = typeof (body as Any).transactionId === 'string' ? (body as Any).transactionId : null;
    try {
      await this.prisma.$transaction(async (tx) => {
        const inb = await tx.inboundRequest.create({
          data: {
            requestId: h.requestId!, kind: KINDS[route], tenantId: hip.tenantId, facilityId: hip.facilityId, hipId: hip.hipId, transactionId,
            payloadEnc: this.crypto.encryptJson(body), headerNames: [...new Set(h.headerNames.map((n) => n.toLowerCase()))].sort(), receivedAt: this.clock.now(),
          },
        });
        await this.jobs.enqueue(INBOUND_JOB, { inboundId: inb.id }, { tx, maxAttempts: 3 });
      });
    } catch (e) {
      if ((e as { code?: string }).code !== 'P2002') throw e;
      await log('DUPLICATE', hip);
      return; // the same request again: acknowledged, answered once
    }
    await log(undefined, hip);
    this.jobs.kick();
  }

  /** Works out the answer and sends it. Safe to run twice: an answered request is skipped. */
  async process(inboundId: string) {
    const inb = await this.prisma.inboundRequest.findUnique({ where: { id: inboundId } });
    if (!inb || inb.status !== 'RECEIVED') return;
    if (inb.kind !== 'DISCOVER' && inb.kind !== 'LINK_INIT' && inb.kind !== 'LINK_CONFIRM') return; // consent and data requests are handled by DataFlowService
    const body = this.crypto.decryptJson<Any>(inb.payloadEnc);
    const answer = inb.kind === 'DISCOVER' ? await this.discover(inb, body) : inb.kind === 'LINK_INIT' ? await this.init(inb, body) : await this.confirm(inb, body);
    const { op, path } = ANSWERS[inb.kind];
    const requestId = randomUUID();
    await this.prisma.hiecmRequest.create({
      data: { requestId, operation: op, tenantId: inb.tenantId, facilityId: inb.facilityId, hipId: inb.hipId, patientId: answer.patientId, careContextIds: answer.careContextIds ?? [], status: 'ACCEPTED', sentAt: this.clock.now() },
    });
    let ok = true;
    let error: string | null = null;
    try {
      // The on-discover example in the NHA collection carries the facility id in X-HIU-ID; on-init and on-confirm carry none.
      await this.client.hiecm({ tenantId: inb.tenantId, facilityId: inb.facilityId }, `m2.${op.toLowerCase()}`, path, { ...answer.body, response: { requestId: inb.requestId } }, requestId,
        inb.kind === 'DISCOVER' ? { 'X-HIU-ID': inb.hipId } : {});
      await this.prisma.hiecmRequest.update({ where: { requestId }, data: { status: 'ANSWERED', answeredAt: this.clock.now() } });
    } catch (e) {
      ok = false;
      const code = e instanceof AbdmException ? e.abdmCode ?? e.kind : 'ERROR';
      error = e instanceof AbdmException ? e.message : (e as Error).name;
      await this.prisma.hiecmRequest.update({ where: { requestId }, data: { status: 'REFUSED', errorCode: code, errorMessage: error, answeredAt: this.clock.now(), httpStatus: e instanceof AbdmException ? e.upstreamStatus : null } });
    }
    await answer.after?.(ok);
    await this.prisma.inboundRequest.update({
      where: { id: inb.id },
      data: { status: ok ? 'ANSWERED' : 'ANSWER_FAILED', outcome: answer.outcome, patientId: answer.patientId, careContextIds: answer.careContextIds ?? [], answerError: error, answeredAt: this.clock.now() },
    });
  }

  // ---- discover ------------------------------------------------------------------------------

  private async discover(inb: InboundRequest, body: Any): Promise<Answer> {
    const fail = (code: string, message: string, outcome: string): Answer => ({ body: { transactionId: inb.transactionId, error: { code, message } }, outcome });
    const p: Any = body.patient ?? {};
    const verified: Any[] = Array.isArray(p.verifiedIdentifiers) ? p.verifiedIdentifiers : [];
    const unverified: Any[] = Array.isArray(p.unverifiedIdentifiers) ? p.unverifiedIdentifiers : [];
    const mobile = mobile10(verified.find((i) => String(i?.type).toUpperCase() === 'MOBILE')?.value);
    const mr = unverified.find((i) => String(i?.type).toUpperCase() === 'MR')?.value;
    const query = { mobile, name: typeof p.name === 'string' ? p.name : '', gender: genderOf(p.gender), yearOfBirth: Number.isInteger(Number(p.yearOfBirth)) ? Number(p.yearOfBirth) : null };
    const address = typeof p.id === 'string' ? p.id : null;

    const base = { tenantId: inb.tenantId, deletedAt: null };
    const byMobile = mobile ? await this.prisma.patient.findMany({ where: { ...base, phone: { endsWith: mobile } }, take: 50 }) : [];
    const byMr = typeof mr === 'string' ? await this.prisma.patient.findMany({ where: { ...base, uhid: mr } }) : [];
    const matchedBy: string[] = [];
    const found = new Map<string, (typeof byMobile)[number]>();
    for (const c of matchCandidates(query, byMobile)) { found.set(c.id, byMobile.find((x) => x.id === c.id)!); if (!matchedBy.includes('MOBILE')) matchedBy.push('MOBILE'); }
    for (const c of matchCandidates(query, byMr)) { found.set(c.id, byMr.find((x) => x.id === c.id)!); if (!matchedBy.includes('MR')) matchedBy.push('MR'); }

    // A patient who holds a different verified ABHA address is someone else.
    const people = [];
    for (const pt of found.values()) {
      const own = await this.verifiedAddress(pt.id);
      if (!own || !address || own.toLowerCase() === address.toLowerCase()) people.push(pt);
    }
    if (!people.length) return fail(HIP_CODE.noMatch, 'No records found for these details at this facility', 'NO_MATCH');
    if (people.length > 1) return fail(HIP_CODE.ambiguous, 'More than one patient matches these details; please contact the facility', 'AMBIGUOUS');
    const patient = people[0]!;

    // Only unlinked visits at this facility that have records behind them.
    const contexts = await this.prisma.careContext.findMany({
      where: { patientId: patient.id, facilityId: inb.facilityId, isActive: true, linkStatus: { in: OPEN }, documents: { some: SHAREABLE } },
      orderBy: { createdAt: 'asc' },
    });
    if (!contexts.length) return { ...fail(HIP_CODE.noRecords, 'No unlinked records for this patient at this facility', 'NO_RECORDS'), patientId: patient.id };
    const withTypes = await Promise.all(contexts.map(async (c) => ({ ...c, hiTypes: await this.hiTypes(c.id) })));
    return {
      body: { transactionId: inb.transactionId, patient: groupForLinking({ referenceNumber: patient.uhid, display: patient.fullName }, withTypes), matchedBy },
      outcome: 'MATCHED', patientId: patient.id, careContextIds: contexts.map((c) => c.id),
    };
  }

  // ---- link init -----------------------------------------------------------------------------

  private async init(inb: InboundRequest, body: Any): Promise<Answer> {
    const fail = (code: string, message: string, outcome: string, patientId?: string): Answer => ({ body: { transactionId: inb.transactionId, error: { code, message } }, outcome, patientId });
    const discovery = inb.transactionId
      ? await this.prisma.inboundRequest.findFirst({ where: { kind: 'DISCOVER', transactionId: inb.transactionId, hipId: inb.hipId, outcome: 'MATCHED' }, orderBy: { receivedAt: 'desc' } })
      : null;
    if (!discovery?.patientId) return fail(HIP_CODE.unknownTxn, 'This linking request does not follow a discovery at this facility', 'UNKNOWN_TRANSACTION');
    const refs: string[] = (Array.isArray(body.patient) ? body.patient : []).flatMap((g: Any) => (Array.isArray(g?.careContexts) ? g.careContexts : [])).map((c: Any) => String(c?.referenceNumber ?? ''));
    const unique = [...new Set(refs)];
    const chosen = await this.prisma.careContext.findMany({ where: { referenceNumber: { in: unique }, id: { in: discovery.careContextIds } } });
    if (!unique.length || chosen.length !== unique.length) return fail(HIP_CODE.unknownTxn, 'The selected records were not offered in the discovery', 'UNKNOWN_CONTEXT', discovery.patientId);
    if (chosen.some((c) => c.linkStatus === 'LINKED')) return fail(ALREADY_LINKED, 'This care contexts has been already linked', 'ALREADY_LINKED', discovery.patientId);
    if (!this.otp.configured) return fail(HIP_CODE.otpUnavailable, 'This facility cannot send the linking OTP at present', 'OTP_UNAVAILABLE', discovery.patientId);

    const patient = await this.prisma.patient.findUniqueOrThrow({ where: { id: discovery.patientId } });
    const to = mobile10(patient.phone);
    if (!to) return fail(HIP_CODE.otpUnavailable, 'No mobile number on record to send the OTP to', 'OTP_UNAVAILABLE', patient.id);
    const now = this.clock.now();
    const [lastHour, lastDay] = await Promise.all([
      this.prisma.linkSession.count({ where: { patientId: patient.id, createdAt: { gte: new Date(now.getTime() - 3600_000) } } }),
      this.prisma.linkSession.count({ where: { patientId: patient.id, createdAt: { gte: new Date(now.getTime() - 86_400_000) } } }),
    ]);
    if (lastHour >= MAX_OTP_SESSIONS_PER_HOUR || lastDay >= MAX_OTP_SESSIONS_PER_DAY) {
      return fail(HIP_CODE.otpRateLimited, 'Too many linking attempts for this patient; please try again later', 'OTP_RATE_LIMITED', patient.id);
    }
    const linkRefNumber = randomUUID();
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const expires = new Date(this.clock.now().getTime() + OTP_LIFE_MS);
    const facility = await this.prisma.facility.findUniqueOrThrow({ where: { id: inb.facilityId }, select: { name: true } });
    const ids = chosen.map((c) => c.id);
    await this.prisma.linkSession.create({
      data: {
        tenantId: inb.tenantId, facilityId: inb.facilityId, hipId: inb.hipId, patientId: patient.id, transactionId: inb.transactionId!,
        abhaAddress: typeof body.abhaAddress === 'string' ? body.abhaAddress : '', careContextIds: ids, linkRefNumber, otpHash: this.hash(linkRefNumber, code), otpExpiresAt: expires, createdAt: now,
      },
    });
    try {
      await this.otp.send(to, `${code} is your OTP to link your records from ${facility.name} with your ABHA. It expires in 10 minutes. Do not share it.`);
    } catch {
      await this.prisma.linkSession.update({ where: { linkRefNumber }, data: { status: 'FAILED' } });
      return fail(HIP_CODE.otpUnavailable, 'The OTP could not be sent; please try again later', 'OTP_UNAVAILABLE', patient.id);
    }
    return {
      body: {
        transactionId: inb.transactionId,
        link: { referenceNumber: linkRefNumber, authenticationType: 'DIRECT', meta: { communicationMedium: 'MOBILE', communicationHint: 'OTP', communicationExpiry: expires.toISOString() } },
      },
      outcome: 'OTP_SENT', patientId: patient.id, careContextIds: ids,
      after: async (ok) => {
        if (!ok) return;
        await this.move(ids, 'LINK_REQUESTED');
        await this.move(ids, 'AWAITING_PATIENT');
      },
    };
  }

  // ---- link confirm --------------------------------------------------------------------------

  private async confirm(inb: InboundRequest, body: Any): Promise<Answer> {
    const fail = (code: string, message: string, outcome: string, patientId?: string, ids?: string[]): Answer => ({ body: { error: { code, message } }, outcome, patientId, careContextIds: ids });
    const ref = typeof body.confirmation?.linkRefNumber === 'string' ? body.confirmation.linkRefNumber : '';
    const token = typeof body.confirmation?.token === 'string' ? body.confirmation.token : '';
    const session = ref ? await this.prisma.linkSession.findFirst({ where: { linkRefNumber: ref, hipId: inb.hipId } }) : null;
    if (!session || session.status !== 'OTP_SENT') return fail(HIP_CODE.unknownLink, 'This linking request is not open', 'UNKNOWN_LINK', session?.patientId);
    const ids = session.careContextIds;
    if (session.otpExpiresAt < this.clock.now()) {
      await this.prisma.linkSession.update({ where: { id: session.id }, data: { status: 'EXPIRED' } });
      await this.move(ids, 'EXPIRED');
      return fail(HIP_CODE.otpExpired, 'The OTP has expired; please start linking again', 'OTP_EXPIRED', session.patientId, ids);
    }
    const claimed = await this.prisma.linkSession.updateMany({ where: { id: session.id, status: 'OTP_SENT', attempts: session.attempts }, data: { attempts: { increment: 1 } } });
    if (claimed.count !== 1) return fail(HIP_CODE.unknownLink, 'This linking request is being processed', 'BUSY', session.patientId, ids);
    if (!this.same(this.hash(ref, token), session.otpHash)) {
      if (session.attempts + 1 >= MAX_OTP_ATTEMPTS) {
        await this.prisma.linkSession.update({ where: { id: session.id }, data: { status: 'FAILED' } });
        await this.move(ids, 'ABDM_REJECTED', 'Linking by the patient: too many wrong OTPs');
        return fail(HIP_CODE.tooManyAttempts, 'Too many wrong OTPs; please start linking again', 'OTP_ATTEMPTS', session.patientId, ids);
      }
      return fail(HIP_CODE.otpInvalid, 'The OTP is incorrect', 'OTP_INVALID', session.patientId, ids);
    }

    await this.prisma.linkSession.update({ where: { id: session.id }, data: { status: 'CONFIRMED', confirmedAt: this.clock.now() } });
    const patient = await this.prisma.patient.findUniqueOrThrow({ where: { id: session.patientId } });
    const contexts = await this.prisma.careContext.findMany({ where: { id: { in: ids } }, orderBy: { createdAt: 'asc' } });
    const withTypes = await Promise.all(contexts.map(async (c) => ({ ...c, hiTypes: await this.hiTypes(c.id) })));
    return {
      body: { patient: groupForLinking({ referenceNumber: patient.uhid, display: patient.fullName }, withTypes) },
      outcome: 'LINKED', patientId: patient.id, careContextIds: ids,
      // ABDM accepting our confirmation is what establishes the link; until then the visits are not linked.
      after: async (ok) => {
        if (ok) {
          await this.move(ids, 'ABDM_CONFIRMED');
          for (const id of ids) await this.audit.record({ action: 'abdm.care-context.linked', resourceType: 'CareContext', resourceId: id, tenantId: session.tenantId, metadata: { by: 'patient' } });
        } else {
          await this.move(ids, 'ABDM_REJECTED', 'Linking by the patient: ABDM did not accept the confirmation');
        }
      },
    };
  }

  // ---- helpers -------------------------------------------------------------------------------

  private hash(ref: string, otp: string) {
    return this.crypto.index(`link-otp:${ref}:${otp}`);
  }

  private same(a: string, b: string) {
    const x = Buffer.from(a);
    const y = Buffer.from(b);
    return x.length === y.length && timingSafeEqual(x, y);
  }

  private async verifiedAddress(patientId: string): Promise<string | null> {
    const link = await this.prisma.patientAbha.findUnique({ where: { patientId } });
    if (!link || link.environment !== this.settings.mode) return null;
    const a = await this.prisma.patientAbhaAddress.findFirst({ where: { patientId, unlinkedAt: null, environment: this.settings.mode }, orderBy: [{ preferred: 'desc' }, { linkedAt: 'desc' }] });
    try {
      return a ? this.crypto.decrypt(a.addressEnc) : null;
    } catch {
      return null;
    }
  }

  private async hiTypes(careContextId: string): Promise<HiType[]> {
    const docs = await this.prisma.fhirDocument.findMany({ where: { careContextId, ...SHAREABLE, hiType: { not: null } }, select: { hiType: true } });
    return [...new Set(docs.map((d) => d.hiType!))];
  }

  private async move(ids: string[], event: LinkEvent, linkError?: string) {
    const now = this.clock.now();
    for (const id of ids) {
      const cc = await this.prisma.careContext.findUnique({ where: { id }, select: { linkStatus: true } });
      const next = cc && nextLinkStatus(cc.linkStatus, event);
      if (!next) continue;
      const data: Prisma.CareContextUpdateManyMutationInput = { linkStatus: next, linkStatusAt: now, linkError: linkError ?? null, ...(next === 'LINKED' ? { linkedAt: now } : {}) };
      await this.prisma.careContext.updateMany({ where: { id, linkStatus: cc.linkStatus }, data });
    }
  }
}
