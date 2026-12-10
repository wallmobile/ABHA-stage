import { BadRequestException, Inject, Injectable, Logger, NotFoundException, OnModuleInit, Optional } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { AuditService } from '../../audit/audit.service';
import { CLOCK, type Clock } from '../../common/clock';
import type { CareContext, HiecmOperation, HiType, LinkToken } from '../../generated/prisma/client';
import { JobsService } from '../../jobs/jobs.service';
import { PrismaService } from '../../prisma/prisma.service';
import { AbdmClient } from '../client/abdm-client';
import { AbdmException } from '../client/errors';
import { ABDM_MOCK, type MockAbdm } from '../client/mock-transport';
import { FieldCrypto } from '../crypto';
import { AbdmSettings } from '../settings';
import { groupForLinking, nextLinkStatus, type LinkEvent } from './care-contexts';
import { SHAREABLE } from './care-contexts.service';

export const LINK_JOB = 'abdm.link';
export const LINK_PATIENT_JOB = 'abdm.link-patient';
export const NOTIFY_JOB = 'abdm.context-notify';

/** The specification gives a link token a life of six months. */
const TOKEN_LIFE_MS = 180 * 24 * 3600_000;
/** How long an accepted call may wait for its callback before we stop waiting. No timeout is published. */
export const ANSWER_WINDOW_MS = 10 * 60_000;
const MAX_CLOCK_SKEW_MS = 15 * 60_000;
/** The literal HIE-CM sends on a successful link (NHA M2 test pack, HIP_INTI_LINK_505). */
const LINKED_STATUS = 'Successfully Linked care context';
/** Codes that mean the link token itself is unusable: a new one must be requested. */
const TOKEN_CODES = new Set(['ABDM-1026', 'ABDM-1038', 'ABDM-1062', 'ABDM-1063']);
const OPEN: CareContext['linkStatus'][] = ['NOT_LINKED', 'FAILED', 'EXPIRED'];
const GENDER: Record<string, string> = { MALE: 'M', FEMALE: 'F', OTHER: 'O', UNDISCLOSED: 'U' };

const ROUTES: Record<string, HiecmOperation> = {
  'hip/token/on-generate-token': 'LINK_TOKEN',
  'link/on_carecontext': 'LINK_CARE_CONTEXT',
  'links/context/on-notify': 'CONTEXT_NOTIFY',
  'patients/sms/on-notify': 'SMS_NOTIFY',
};
export type CallbackRoute = keyof typeof ROUTES;

interface CallbackHeaders { authorization?: string; requestId?: string; hipId?: string; timestamp?: string; correlationId?: string }
type Body = Record<string, unknown> & { response?: { requestId?: unknown }; error?: { code?: unknown; message?: unknown } };

/**
 * HIP-initiated linking (NHA M2): link token, linking of care contexts, notification of new records on a linked
 * care context, and the SMS with a deep link for a patient who has no ABHA.
 *
 * Nothing waits for ABDM. Each call is recorded (HiecmRequest) before it is sent, returns on ABDM's 202, and its
 * outcome arrives on a callback matched by REQUEST-ID. State lives on the records, so a restart loses nothing.
 * A care context becomes LINKED only when ABDM's callback confirms it.
 */
@Injectable()
export class HipLinkingService implements OnModuleInit {
  private readonly logger = new Logger('HipLinking');

  constructor(
    private readonly prisma: PrismaService,
    private readonly client: AbdmClient,
    private readonly settings: AbdmSettings,
    private readonly crypto: FieldCrypto,
    private readonly jobs: JobsService,
    private readonly audit: AuditService,
    @Inject(CLOCK) private readonly clock: Clock,
    @Optional() @Inject(ABDM_MOCK) private readonly mock: MockAbdm | null,
  ) {}

  onModuleInit() {
    this.jobs.register(LINK_JOB, ({ careContextId, manual }) => this.link(careContextId, manual === '1'));
    this.jobs.register(LINK_PATIENT_JOB, ({ patientId }) => this.linkPatient(patientId));
    this.jobs.register(NOTIFY_JOB, ({ careContextId, hiTypes }) => this.notify(careContextId, hiTypes!.split(',') as HiType[]));
    // The simulator answers through the same checks as a real callback.
    this.mock?.setCallbackSink((route, headers, body) => this.receive(route as CallbackRoute, headers, body).then(() => undefined));
  }

  /** Called when a visit gets a new shareable record. Linking needs no click at the desk. */
  async recordAdded(careContextId: string, hiType: HiType) {
    const cc = await this.prisma.careContext.findUnique({ where: { id: careContextId }, select: { linkStatus: true } });
    if (!cc) return;
    if (cc.linkStatus === 'LINKED') await this.jobs.enqueue(NOTIFY_JOB, { careContextId, hiTypes: hiType });
    else await this.jobs.enqueue(LINK_JOB, { careContextId });
  }

  /** "Link now" at the desk: queues the same work the automatic path does. */
  async requestLink(careContextId: string) {
    await this.jobs.enqueue(LINK_JOB, { careContextId, manual: '1' });
    this.jobs.kick();
  }

  /** Resolves when queued work and simulated callbacks have settled (tests). */
  async idle() {
    for (let i = 0; i < 10; i++) {
      await this.jobs.idle();
      if (!this.mock) return;
      await this.mock.settled();
      await this.jobs.idle();
    }
  }

  // ---- outbound --------------------------------------------------------------------------------

  private async linkPatient(patientId: string) {
    const contexts = await this.prisma.careContext.findMany({ where: { patientId, isActive: true, documents: { some: SHAREABLE } }, select: { id: true } });
    for (const c of contexts) await this.jobs.enqueue(LINK_JOB, { careContextId: c.id });
  }

  /**
   * Links one visit (and any other waiting visit of the same patient). An automatic attempt never repeats a
   * refused link-token request: ABDM would answer the retry as a duplicate (ABDM-1092) and hide the real cause.
   * Only a request from the desk (manual) tries again.
   */
  async link(careContextId: string, manual = false) {
    if (this.settings.disabledReason) return;
    let cc = await this.prisma.careContext.findUnique({ where: { id: careContextId } });
    if (!cc?.isActive) return;
    const hip = await this.hipOf(cc.facilityId);
    if (!hip) return; // facility not registered with ABDM (HFR): nothing can be linked yet
    if (!(await this.hiTypes(cc.id)).length) return; // never link a visit with nothing behind it
    const abha = await this.abhaOf(cc.patientId);
    if (!abha) return this.smsNotify(cc, hip);

    await this.expireUnanswered(cc.patientId);
    cc = await this.prisma.careContext.findUniqueOrThrow({ where: { id: careContextId } });
    if (!OPEN.includes(cc.linkStatus) && !(cc.linkStatus === 'INITIATED' && !(await this.inFlight(cc.id)))) return;

    const token = await this.prisma.linkToken.findFirst({
      where: { patientId: cc.patientId, hipId: hip.hipId, abhaAddress: abha.address, status: 'ACTIVE', expiresAt: { gt: this.clock.now() } },
    });
    if (token) return this.sendLink(cc.patientId, hip, abha.address, token);
    if (!manual) {
      const last = await this.prisma.linkToken.findFirst({ where: { patientId: cc.patientId, hipId: hip.hipId, abhaAddress: abha.address }, orderBy: { requestedAt: 'desc' } });
      if (last?.status === 'FAILED' && cc.linkStatus === 'FAILED') return;
    }
    return this.requestToken(cc, hip, abha.address);
  }

  private async requestToken(cc: CareContext, hip: Hip, address: string) {
    await this.move([cc.id], 'LINK_REQUESTED');
    // One request at a time per patient and address: the answer links every waiting visit.
    const open = await this.prisma.linkToken.findFirst({ where: { patientId: cc.patientId, hipId: hip.hipId, abhaAddress: address, status: 'REQUESTED' } });
    if (open) return;
    const patient = await this.prisma.patient.findUniqueOrThrow({ where: { id: cc.patientId } });
    const requestId = randomUUID();
    const now = this.clock.now();
    let token: LinkToken;
    try {
      token = await this.prisma.$transaction(async (tx) => {
        const t = await tx.linkToken.create({ data: { tenantId: cc.tenantId, facilityId: cc.facilityId, hipId: hip.hipId, patientId: cc.patientId, abhaAddress: address, status: 'REQUESTED', requestedAt: now } });
        await tx.hiecmRequest.create({ data: { requestId, operation: 'LINK_TOKEN', tenantId: cc.tenantId, facilityId: cc.facilityId, hipId: hip.hipId, patientId: cc.patientId, linkTokenId: t.id, status: 'ACCEPTED', sentAt: now } });
        return t;
      });
    } catch {
      return; // another worker asked at the same moment
    }
    const body = { abhaAddress: address, name: patient.fullName, gender: GENDER[patient.gender] ?? 'U', yearOfBirth: patient.dateOfBirth.getUTCFullYear() };
    try {
      await this.client.hiecm({ tenantId: cc.tenantId, facilityId: cc.facilityId }, 'm2.link-token', '/api/hiecm/v3/token/generate-token', body, requestId, { 'X-HIP-ID': hip.hipId });
    } catch (e) {
      const { code, message, status } = this.refusal(e);
      await this.prisma.hiecmRequest.update({ where: { requestId }, data: { status: 'REFUSED', httpStatus: status, errorCode: code, errorMessage: message, answeredAt: this.clock.now() } });
      await this.prisma.linkToken.update({ where: { id: token.id }, data: { status: 'FAILED', errorCode: code, errorMessage: message } });
      await this.failWaiting(cc.patientId, hip.hipId, `Asking ABDM for a link token: refused. ${code ? `${code}, ` : ''}${message}`);
    }
  }

  private async sendLink(patientId: string, hip: Hip, address: string, token: LinkToken) {
    const patient = await this.prisma.patient.findUniqueOrThrow({ where: { id: patientId } });
    const requestId = randomUUID();
    // Choosing the visits and recording the request happen under a lock per patient and HIP, so two workers
    // (several API instances share the queue) can never both send a link for the same visit.
    const claimed = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`hip-link:${patientId}:${hip.hipId}`}))`;
      // Every visit of this patient at this HIP that has records and is not linked or already being linked.
      const candidates = await tx.careContext.findMany({
        where: { patientId, facilityId: hip.facilityId, isActive: true, linkStatus: { in: [...OPEN, 'INITIATED'] }, documents: { some: SHAREABLE } },
        orderBy: { createdAt: 'asc' },
      });
      const contexts: (CareContext & { hiTypes: HiType[] })[] = [];
      for (const c of candidates) {
        // Waiting for ABDM's answer (ACCEPTED), or answered and about to be marked linked (ANSWERED): either way, not again.
        const busy = await tx.hiecmRequest.findFirst({ where: { operation: 'LINK_CARE_CONTEXT', status: { in: ['ACCEPTED', 'ANSWERED'] }, careContextIds: { has: c.id } }, select: { id: true } });
        if (!busy) contexts.push({ ...c, hiTypes: await this.hiTypes(c.id) });
      }
      if (contexts.length) {
        await tx.hiecmRequest.create({
          data: { requestId, operation: 'LINK_CARE_CONTEXT', tenantId: patient.tenantId, facilityId: hip.facilityId, hipId: hip.hipId, patientId, careContextIds: contexts.map((c) => c.id), linkTokenId: token.id, status: 'ACCEPTED', sentAt: this.clock.now() },
        });
      }
      return contexts;
    });
    if (!claimed.length) return;
    const body = { abhaAddress: address, patient: groupForLinking({ referenceNumber: patient.uhid, display: patient.fullName }, claimed) };
    const ids = claimed.map((c) => c.id);
    await this.move(ids, 'LINK_REQUESTED');
    try {
      await this.client.hiecm({ tenantId: patient.tenantId, facilityId: hip.facilityId }, 'm2.link-carecontext', '/api/hiecm/hip/v3/link/carecontext', body, requestId, {
        'X-HIP-ID': hip.hipId, 'X-LINK-TOKEN': this.crypto.decrypt(token.tokenEnc!),
      });
    } catch (e) {
      const { code, message, status } = this.refusal(e);
      await this.prisma.hiecmRequest.update({ where: { requestId }, data: { status: 'REFUSED', httpStatus: status, errorCode: code, errorMessage: message, answeredAt: this.clock.now() } });
      if (code && TOKEN_CODES.has(code)) await this.prisma.linkToken.update({ where: { id: token.id }, data: { status: 'REVOKED', errorCode: code, errorMessage: message } });
      await this.move(ids, 'ABDM_REJECTED', `Linking: refused. ${code ? `${code}, ` : ''}${message}`);
    }
  }

  /** A linked visit got a new record: tell HIE-CM so the patient's app can pull it. */
  async notify(careContextId: string, hiTypes: HiType[]) {
    if (this.settings.disabledReason) return;
    const cc = await this.prisma.careContext.findUnique({ where: { id: careContextId } });
    if (cc?.linkStatus !== 'LINKED') return;
    const hip = await this.hipOf(cc.facilityId);
    const abha = await this.abhaOf(cc.patientId);
    if (!hip || !abha) return;
    const body = {
      notification: {
        patient: { id: abha.address },
        careContext: { patientReference: abha.address, careContextReference: cc.referenceNumber },
        hiTypes, date: this.clock.now().toISOString(), hip: { id: hip.hipId },
      },
    };
    await this.send('CONTEXT_NOTIFY', 'm2.context-notify', '/api/hiecm/hip/v3/link/context/notify', body, cc, hip, { 'X-HIP-ID': hip.hipId });
  }

  /** A patient without an ABHA address got a record: HIE-CM sends them an SMS with a deep link, once per visit. */
  private async smsNotify(cc: CareContext, hip: Hip) {
    if (cc.smsNotifiedAt) return;
    const patient = await this.prisma.patient.findUniqueOrThrow({ where: { id: cc.patientId }, select: { phone: true } });
    const phoneNo = patient.phone.replace(/\D/g, '').slice(-10);
    if (phoneNo.length !== 10) return;
    const claimed = await this.prisma.careContext.updateMany({ where: { id: cc.id, smsNotifiedAt: null }, data: { smsNotifiedAt: this.clock.now() } });
    if (claimed.count !== 1) return;
    const ok = await this.send('SMS_NOTIFY', 'm2.sms-notify', '/api/hiecm/hip/v3/link/patient/links/sms/notify2', { notification: { phoneNo, hip: { id: hip.hipId, name: hip.name } } }, cc, hip, {});
    // A refused SMS can be tried again with the next record.
    if (!ok) await this.prisma.careContext.update({ where: { id: cc.id }, data: { smsNotifiedAt: null } });
  }

  private async send(operation: HiecmOperation, name: string, path: string, body: unknown, cc: CareContext, hip: Hip, headers: Record<string, string>) {
    const requestId = randomUUID();
    await this.prisma.hiecmRequest.create({
      data: { requestId, operation, tenantId: cc.tenantId, facilityId: cc.facilityId, hipId: hip.hipId, patientId: cc.patientId, careContextIds: [cc.id], status: 'ACCEPTED', sentAt: this.clock.now() },
    });
    try {
      await this.client.hiecm({ tenantId: cc.tenantId, facilityId: cc.facilityId }, name, path, body, requestId, headers);
      return true;
    } catch (e) {
      const { code, message, status } = this.refusal(e);
      await this.prisma.hiecmRequest.update({ where: { requestId }, data: { status: 'REFUSED', httpStatus: status, errorCode: code, errorMessage: message, answeredAt: this.clock.now() } });
      return false;
    }
  }

  // ---- inbound ---------------------------------------------------------------------------------

  /**
   * A HIE-CM callback. Checked before anything is done with it: a bearer token, a REQUEST-ID, a recent TIMESTAMP,
   * an X-HIP-ID we serve, and a response.requestId we sent for this kind of call and have not handled yet.
   * NHA publishes no key to verify the token, so the caller cannot be proven to be ABDM.
   */
  async receive(route: CallbackRoute, headers: CallbackHeaders, raw: unknown) {
    this.settings.assertEnabled();
    const started = Date.now();
    const operation = ROUTES[route];
    const body = (raw && typeof raw === 'object' ? raw : {}) as Body;
    const answers = typeof body.response?.requestId === 'string' ? body.response.requestId : undefined;
    const log = (errorCode?: string, facilityId?: string, tenantId?: string) =>
      this.prisma.abdmLog.create({
        data: {
          direction: 'IN', operation: `m2.callback.${route}`, environment: this.settings.mode, requestId: headers.requestId ?? 'none',
          correlationId: headers.correlationId, tenantId, facilityId, httpStatus: errorCode ? 400 : 202, errorCode, durationMs: Date.now() - started,
        },
      });

    if (!/^Bearer \S+/i.test(headers.authorization ?? '')) { await log('NO_TOKEN'); throw new BadRequestException('Missing bearer token'); }
    if (!headers.requestId || !/^[\w-]{8,80}$/.test(headers.requestId)) { await log('NO_REQUEST_ID'); throw new BadRequestException('Missing REQUEST-ID'); }
    const sentAt = Date.parse(headers.timestamp ?? '');
    if (Number.isNaN(sentAt) || Math.abs(this.clock.now().getTime() - sentAt) > MAX_CLOCK_SKEW_MS) {
      await log('BAD_TIMESTAMP');
      throw new BadRequestException('TIMESTAMP is missing or outside the accepted window');
    }
    const hip = headers.hipId ? await this.prisma.abdmFacility.findFirst({ where: { hipId: headers.hipId, isActive: true } }) : null;
    if (!hip) { await log('UNKNOWN_FACILITY'); throw new NotFoundException('Facility not served'); }
    const req = answers ? await this.prisma.hiecmRequest.findUnique({ where: { requestId: answers } }) : null;
    if (!req || req.hipId !== hip.hipId || req.operation !== operation) {
      await log('UNKNOWN_REQUEST', hip.facilityId, hip.tenantId);
      throw new BadRequestException('Unknown response.requestId');
    }
    if (req.status !== 'ACCEPTED') {
      await log('DUPLICATE', req.facilityId, req.tenantId);
      return; // already handled: acknowledge again, change nothing
    }

    const err = body.error && typeof body.error === 'object' ? { code: String(body.error.code ?? ''), message: String(body.error.message ?? 'ABDM reported an error') } : null;
    const now = this.clock.now();
    const answered = await this.prisma.hiecmRequest.updateMany({
      where: { id: req.id, status: 'ACCEPTED' },
      data: { status: err ? 'FAILED' : 'ANSWERED', errorCode: err?.code || null, errorMessage: err?.message ?? null, answeredAt: now },
    });
    if (answered.count !== 1) { await log('DUPLICATE', req.facilityId, req.tenantId); return; }

    if (operation === 'LINK_TOKEN') await this.onToken(req, body, err);
    else if (operation === 'LINK_CARE_CONTEXT') await this.onLinked(req, body, err);
    else if (err) {
      // A notification that failed is recorded on the request; the visit stays linked.
    } else if ((body.acknowledgement as { status?: string } | undefined)?.status !== 'SUCCESS') {
      await this.prisma.hiecmRequest.update({ where: { id: req.id }, data: { status: 'FAILED', errorMessage: 'ABDM did not acknowledge with SUCCESS' } });
    }
    await log(undefined, req.facilityId, req.tenantId);
    this.jobs.kick();
  }

  private async onToken(req: { id: string; linkTokenId: string | null; patientId: string | null; hipId: string }, body: Body, err: { code: string; message: string } | null) {
    const token = req.linkTokenId ? await this.prisma.linkToken.findUnique({ where: { id: req.linkTokenId } }) : null;
    if (!token || !req.patientId) return;
    const value = typeof body.linkToken === 'string' ? body.linkToken : null;
    const sameAddress = typeof body.abhaAddress === 'string' && body.abhaAddress.toLowerCase() === token.abhaAddress.toLowerCase();
    if (err || !value || !sameAddress) {
      const message = err ? `${err.code ? `${err.code}, ` : ''}${err.message}` : !value ? 'ABDM answered without a link token' : 'ABDM issued the token for a different ABHA address';
      await this.prisma.linkToken.update({ where: { id: token.id }, data: { status: 'FAILED', errorCode: err?.code ?? null, errorMessage: message } });
      if (!err) await this.prisma.hiecmRequest.update({ where: { id: req.id }, data: { status: 'FAILED', errorMessage: message } });
      await this.failWaiting(req.patientId, req.hipId, `Asking ABDM for a link token: ${message}`);
      return;
    }
    const now = this.clock.now();
    await this.prisma.linkToken.update({
      where: { id: token.id },
      data: { status: 'ACTIVE', tokenEnc: this.crypto.encrypt(value), issuedAt: now, expiresAt: new Date(now.getTime() + TOKEN_LIFE_MS) },
    });
    // The token is here: link every visit that was waiting for it.
    const waiting = await this.prisma.careContext.findMany({ where: { patientId: req.patientId, facilityId: token.facilityId, linkStatus: 'INITIATED' }, select: { id: true } });
    for (const c of waiting) await this.jobs.enqueue(LINK_JOB, { careContextId: c.id });
  }

  private async onLinked(req: { id: string; careContextIds: string[]; linkTokenId: string | null; tenantId: string }, body: Body, err: { code: string; message: string } | null) {
    if (err) {
      if (TOKEN_CODES.has(err.code) && req.linkTokenId) {
        await this.prisma.linkToken.update({ where: { id: req.linkTokenId }, data: { status: 'REVOKED', errorCode: err.code, errorMessage: err.message } });
      }
      await this.move(req.careContextIds, 'ABDM_REJECTED', `Linking: ${err.code ? `${err.code}, ` : ''}${err.message}`);
      return;
    }
    if (body.status !== LINKED_STATUS) {
      const message = 'ABDM answered without confirming the link';
      await this.prisma.hiecmRequest.update({ where: { id: req.id }, data: { status: 'FAILED', errorMessage: message } });
      await this.move(req.careContextIds, 'ABDM_REJECTED', `Linking: ${message}`);
      return;
    }
    await this.move(req.careContextIds, 'ABDM_CONFIRMED');
    for (const id of req.careContextIds) {
      await this.audit.record({ action: 'abdm.care-context.linked', resourceType: 'CareContext', resourceId: id, tenantId: req.tenantId });
    }
  }

  // ---- helpers ---------------------------------------------------------------------------------

  /** Applies a link event to each care context whose current status allows it; others are left alone. */
  private async move(ids: string[], event: LinkEvent, linkError?: string) {
    const now = this.clock.now();
    for (const id of ids) {
      const cc = await this.prisma.careContext.findUnique({ where: { id }, select: { linkStatus: true } });
      if (!cc) continue;
      const next = nextLinkStatus(cc.linkStatus, event);
      if (!next) continue;
      await this.prisma.careContext.updateMany({
        where: { id, linkStatus: cc.linkStatus },
        data: { linkStatus: next, linkStatusAt: now, linkError: linkError ?? null, ...(next === 'LINKED' ? { linkedAt: now } : {}) },
      });
    }
  }

  /** Visits of a patient that were waiting for a token that will not come. */
  private async failWaiting(patientId: string, hipId: string, message: string) {
    const hip = await this.prisma.abdmFacility.findFirst({ where: { hipId } });
    const waiting = await this.prisma.careContext.findMany({ where: { patientId, facilityId: hip?.facilityId, linkStatus: 'INITIATED' }, select: { id: true } });
    const ids: string[] = [];
    for (const c of waiting) if (!(await this.inFlight(c.id))) ids.push(c.id);
    await this.move(ids, 'ABDM_REJECTED', message);
  }

  /** Calls accepted longer ago than the window without an answer stop being waited for; their visits expire. */
  private async expireUnanswered(patientId: string) {
    const before = new Date(this.clock.now().getTime() - ANSWER_WINDOW_MS);
    const stale = await this.prisma.hiecmRequest.findMany({ where: { patientId, status: 'ACCEPTED', sentAt: { lt: before } } });
    for (const r of stale) {
      const gone = await this.prisma.hiecmRequest.updateMany({ where: { id: r.id, status: 'ACCEPTED' }, data: { status: 'NO_ANSWER', answeredAt: this.clock.now() } });
      if (!gone.count) continue;
      const message = 'ABDM accepted the request and no answer came back. Check that a callback URL is registered for this HIP.';
      if (r.operation === 'LINK_TOKEN' && r.linkTokenId) {
        await this.prisma.linkToken.updateMany({ where: { id: r.linkTokenId, status: 'REQUESTED' }, data: { status: 'FAILED', errorMessage: message } });
        const waiting = await this.prisma.careContext.findMany({ where: { patientId, facilityId: r.facilityId, linkStatus: 'INITIATED' }, select: { id: true } });
        await this.move(waiting.map((c) => c.id), 'EXPIRED', `Asking ABDM for a link token: ${message}`);
      }
      if (r.operation === 'LINK_CARE_CONTEXT') await this.move(r.careContextIds, 'EXPIRED', `Linking: ${message}`);
    }
  }

  private async inFlight(careContextId: string) {
    return !!(await this.prisma.hiecmRequest.findFirst({ where: { operation: 'LINK_CARE_CONTEXT', status: 'ACCEPTED', careContextIds: { has: careContextId } }, select: { id: true } }));
  }

  private async hiTypes(careContextId: string): Promise<HiType[]> {
    const docs = await this.prisma.fhirDocument.findMany({ where: { careContextId, ...SHAREABLE, hiType: { not: null } }, select: { hiType: true } });
    return [...new Set(docs.map((d) => d.hiType!))];
  }

  private async hipOf(facilityId: string): Promise<Hip | null> {
    const link = await this.prisma.abdmFacility.findFirst({ where: { facilityId, isActive: true } });
    if (!link) return null;
    const facility = await this.prisma.facility.findUniqueOrThrow({ where: { id: facilityId }, select: { name: true } });
    return { hipId: link.hipId, facilityId, name: facility.name };
  }

  /** The patient's verified ABHA address in the current ABDM environment (a simulator link never counts as real). */
  private async abhaOf(patientId: string): Promise<{ address: string } | null> {
    const link = await this.prisma.patientAbha.findUnique({ where: { patientId } });
    if (!link || link.environment !== this.settings.mode) {
      // The patient linked from their PHR app with an OTP we sent to their registered mobile.
      const session = await this.prisma.linkSession.findFirst({ where: { patientId, status: 'CONFIRMED', abhaAddress: { not: '' } }, orderBy: { confirmedAt: 'desc' } });
      return session ? { address: session.abhaAddress } : null;
    }
    const address = await this.prisma.patientAbhaAddress.findFirst({
      // Only an address ABDM verified. One that came from Scan and Share is self-declared and is never used to link records.
      where: { patientId, unlinkedAt: null, verified: true, environment: this.settings.mode }, orderBy: [{ preferred: 'desc' }, { linkedAt: 'desc' }],
    });
    if (!address) return null;
    try {
      return { address: this.crypto.decrypt(address.addressEnc) };
    } catch (e) {
      this.logger.error(`Could not read an ABHA address: ${(e as Error).name}`);
      return null;
    }
  }

  private refusal(e: unknown) {
    if (e instanceof AbdmException) {
      const message = e.abdmCode === 'ABDM-1092'
        ? 'ABDM refused this as a duplicate of an earlier request. The earlier refusal names the real cause; change the details or wait before trying again.'
        : e.message;
      return { code: e.abdmCode ?? e.kind, message, status: e.upstreamStatus ?? e.getStatus() };
    }
    return { code: 'ERROR', message: (e as Error).name, status: undefined };
  }
}

interface Hip { hipId: string; facilityId: string; name: string }
