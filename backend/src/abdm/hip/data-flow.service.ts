import { BadRequestException, Inject, Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { AuditService } from '../../audit/audit.service';
import { CLOCK, type Clock } from '../../common/clock';
import type { Consent, DataTransfer, InboundRequest, Prisma } from '../../generated/prisma/client';
import { FhirDocumentsService } from '../../fhir/fhir-documents.service';
import { JobsService } from '../../jobs/jobs.service';
import { PrismaService } from '../../prisma/prisma.service';
import { AbdmClient } from '../client/abdm-client';
import { AbdmException } from '../client/errors';
import { FieldCrypto } from '../crypto';
import { AbdmSettings } from '../settings';
import { SHAREABLE } from './care-contexts.service';
import { checkPushUrl, consentAllows, rangeWithin, selectForTransfer, type ConsentTerms } from './consent-rules';
import { decodePublicKey, encrypt, generateKeyMaterial } from './fidelius';

export const DATAFLOW_JOB = 'abdm.dataflow';
export const TRANSFER_JOB = 'abdm.transfer';
const MAX_CLOCK_SKEW_MS = 15 * 60_000;
const MAX_TRANSFER_ATTEMPTS = 3;
/** How long a key we hand out is offered as valid. The specification gives no length; one day is generous for one transfer. */
const KEY_LIFE_MS = 24 * 3600_000;

export type DataFlowRoute = 'consent/request/hip/notify' | 'hip/health-information/request';
type Any = Record<string, any>;
interface Headers { authorization?: string; requestId?: string; hipId?: string; timestamp?: string; headerNames: string[]; correlationId?: string }

/** Our own codes: the specification names none for these refusals, so none looks like an ABDM code. */
const REFUSE = {
  unknownConsent: { code: 'HIP-UNKNOWN-CONSENT', message: 'No such consent at this facility' },
  outsideRange: { code: 'HIP-RANGE-OUTSIDE-CONSENT', message: 'The requested date range is outside the consent' },
  badUrl: { code: 'HIP-BAD-DATA-PUSH-URL', message: 'The data push address cannot be used' },
  badKey: { code: 'HIP-BAD-KEY-MATERIAL', message: 'The key material cannot be used' },
  noRecords: { code: 'HIP-NO-RECORDS', message: 'No shareable records within this consent' },
  badRequest: { code: 'HIP-BAD-REQUEST', message: 'The request is incomplete' },
};

const date = (v: unknown): Date | null => {
  const d = typeof v === 'string' ? new Date(v) : null;
  return d && !Number.isNaN(d.getTime()) ? d : null;
};
const asTerms = (c: Consent): ConsentTerms => ({
  status: c.status, rangeFrom: c.rangeFrom, rangeTo: c.rangeTo, expiresAt: c.expiresAt, hiTypes: c.hiTypes, careContextRefs: c.careContextRefs,
});

/**
 * Consent and encrypted record transfer (NHA M2, HIP side).
 *
 * - A consent notice is checked, stored whole (encrypted) and applied at once, so a revocation takes effect
 *   before anything else is done; our acknowledgement follows from the queue.
 * - A data request is checked against the stored consent (status and expiry, date range, care contexts, HI types),
 *   the push address and the key material. Only then is it acknowledged and the records prepared.
 * - Each record goes in its own page, encrypted with fresh keys, to the HIU's push address. Consent is checked
 *   again before every page. A transfer is TRANSFERRED only when the HIU accepted every page.
 *
 * NHA publishes no key or method to verify the consent artefact's signature, so every consent is stored as
 * UNVERIFIED and the screen says so. Nothing here claims otherwise.
 */
@Injectable()
export class DataFlowService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly client: AbdmClient,
    private readonly settings: AbdmSettings,
    private readonly crypto: FieldCrypto,
    private readonly jobs: JobsService,
    private readonly audit: AuditService,
    private readonly fhir: FhirDocumentsService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  onModuleInit() {
    this.jobs.register(DATAFLOW_JOB, ({ inboundId }) => this.answer(inboundId!));
    this.jobs.register(TRANSFER_JOB, ({ transferId }) => this.transfer(transferId!));
  }

  // ---- inbound ---------------------------------------------------------------------------------

  async receive(route: DataFlowRoute, h: Headers, body: unknown) {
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
    if (!body || typeof body !== 'object') { await log('INVALID_BODY'); throw new BadRequestException('Invalid body'); }
    const b = body as Any;
    const consentRoute = route === 'consent/request/hip/notify';
    const correlation: string | null = consentRoute ? (typeof b.notification?.consentId === 'string' ? b.notification.consentId : null) : (typeof b.transactionId === 'string' ? b.transactionId : null);
    // X-HIP-ID is required on both requests; a consent notice also names the HIP in its detail, and a stored consent knows its own.
    const hipId = h.hipId || (consentRoute ? b.notification?.consentDetail?.hip?.id ?? (correlation ? (await this.prisma.consent.findUnique({ where: { artefactId: correlation }, select: { hipId: true } }))?.hipId : undefined) : undefined);
    const hip = typeof hipId === 'string' ? await this.prisma.abdmFacility.findFirst({ where: { hipId, isActive: true } }) : null;
    if (!hip) { await log('UNKNOWN_FACILITY'); throw new NotFoundException('Facility not served'); }
    if (!correlation) { await log('INVALID_BODY', hip); throw new BadRequestException('Invalid body'); }

    let inb: InboundRequest;
    try {
      inb = await this.prisma.inboundRequest.create({
        data: {
          requestId: h.requestId, kind: consentRoute ? 'CONSENT_NOTIFY' : 'HI_REQUEST', tenantId: hip.tenantId, facilityId: hip.facilityId, hipId: hip.hipId,
          transactionId: correlation, payloadEnc: this.crypto.encryptJson(body), headerNames: [...new Set(h.headerNames.map((n) => n.toLowerCase()))].sort(), receivedAt: this.clock.now(),
        },
      });
    } catch (e) {
      if ((e as { code?: string }).code !== 'P2002') throw e;
      await log('DUPLICATE', hip);
      return; // the same request again: acknowledged, handled once
    }
    // A consent change is applied before we answer: a revocation must not wait behind a transfer in the queue.
    if (consentRoute) await this.applyConsent(inb, b);
    await this.jobs.enqueue(DATAFLOW_JOB, { inboundId: inb.id }, { maxAttempts: 3 });
    await log(undefined, hip);
    this.jobs.kick();
  }

  // ---- consent notice --------------------------------------------------------------------------

  private async applyConsent(inb: InboundRequest, body: Any) {
    const n: Any = body.notification ?? {};
    const artefactId = String(n.consentId);
    const status = String(n.status).toUpperCase();
    const setOutcome = (outcome: string) => this.prisma.inboundRequest.update({ where: { id: inb.id }, data: { outcome } });
    const now = this.clock.now();
    const existing = await this.prisma.consent.findUnique({ where: { artefactId } });

    if (status === 'REVOKED' || status === 'EXPIRED' || status === 'DENIED') {
      if (existing && existing.hipId === inb.hipId) {
        // Only ever moves away from granted: a late or repeated notice cannot change a revoked consent.
        const moved = await this.prisma.consent.updateMany({ where: { id: existing.id, status: 'GRANTED' }, data: { status: status as Consent['status'], statusChangedAt: now } });
        if (moved.count) await this.audit.record({ action: `consent.${status.toLowerCase()}`, resourceType: 'Consent', resourceId: existing.id, tenantId: existing.tenantId });
      }
      return setOutcome(status);
    }
    if (status !== 'GRANTED') return setOutcome('IGNORED'); // REQUESTED is not sent to a HIP; anything else is not ours to act on
    if (existing) return setOutcome('ALREADY_HELD');

    const d: Any = n.consentDetail ?? {};
    const range = { from: date(d.permission?.dateRange?.from), to: date(d.permission?.dateRange?.to) };
    const expiresAt = date(d.permission?.dataEraseAt);
    const refs: string[] = (Array.isArray(d.careContexts) ? d.careContexts : []).map((c: Any) => String(c?.careContextReference ?? '')).filter(Boolean);
    if (d.hip?.id !== inb.hipId || !range.from || !range.to || !expiresAt || range.from > range.to || !refs.length || !Array.isArray(d.hiTypes) || !d.hiu?.id) return setOutcome('INVALID_CONSENT');

    // The care contexts must be ours, at this facility, and all one patient's.
    const known = await this.prisma.careContext.findMany({ where: { referenceNumber: { in: refs }, facilityId: inb.facilityId, tenantId: inb.tenantId }, select: { referenceNumber: true, patientId: true } });
    if (!known.length) return setOutcome('NO_KNOWN_CARE_CONTEXT');
    if (new Set(known.map((k) => k.patientId)).size !== 1) return setOutcome('MIXED_PATIENTS');

    // A revocation or expiry that reached us before the grant stands.
    const earlier = await this.prisma.inboundRequest.findFirst({
      where: { kind: 'CONSENT_NOTIFY', hipId: inb.hipId, transactionId: artefactId, outcome: { in: ['REVOKED', 'EXPIRED', 'DENIED'] } }, orderBy: { receivedAt: 'asc' },
    });
    try {
      const c = await this.prisma.consent.create({
        data: {
          artefactId, tenantId: inb.tenantId, facilityId: inb.facilityId, hipId: inb.hipId, patientId: known[0]!.patientId,
          status: (earlier?.outcome as Consent['status'] | null) ?? 'GRANTED', signature: 'UNVERIFIED',
          detailEnc: this.crypto.encryptJson(d), signatureEnc: typeof n.signature === 'string' ? this.crypto.encrypt(n.signature) : null,
          hiuId: String(d.hiu.id), hiuName: String(d.hiu.name ?? d.hiu.id), purposeCode: String(d.purpose?.code ?? ''), purposeText: String(d.purpose?.text ?? ''),
          hiTypes: d.hiTypes.map(String), accessMode: String(d.permission?.accessMode ?? ''), rangeFrom: range.from, rangeTo: range.to, expiresAt,
          careContextRefs: known.map((k) => k.referenceNumber), receivedAt: now, statusChangedAt: now,
        },
      });
      await this.audit.record({ action: 'consent.received', resourceType: 'Consent', resourceId: c.id, tenantId: c.tenantId, metadata: { status: c.status, hiu: c.hiuId } });
    } catch (e) {
      if ((e as { code?: string }).code !== 'P2002') throw e;
    }
    return setOutcome(earlier ? earlier.outcome! : 'GRANTED');
  }

  // ---- answering ABDM --------------------------------------------------------------------------

  async answer(inboundId: string) {
    const inb = await this.prisma.inboundRequest.findUnique({ where: { id: inboundId } });
    if (!inb || inb.status !== 'RECEIVED' || (inb.kind !== 'CONSENT_NOTIFY' && inb.kind !== 'HI_REQUEST')) return;
    const consentNotice = inb.kind === 'CONSENT_NOTIFY';
    const body = this.crypto.decryptJson<Any>(inb.payloadEnc);
    const result = consentNotice ? { body: { acknowledgement: { status: 'OK', consentId: inb.transactionId } }, outcome: inb.outcome ?? 'ACKNOWLEDGED' } : await this.dataRequest(inb, body);
    const op = consentNotice ? 'ON_CONSENT_NOTIFY' : 'ON_HI_REQUEST';
    const path = consentNotice ? '/api/hiecm/consent/v3/request/hip/on-notify' : '/api/hiecm/data-flow/v3/health-information/hip/on-request';
    const requestId = randomUUID();
    await this.prisma.hiecmRequest.create({ data: { requestId, operation: op, tenantId: inb.tenantId, facilityId: inb.facilityId, hipId: inb.hipId, status: 'ACCEPTED', sentAt: this.clock.now() } });
    let ok = true;
    let error: string | null = null;
    try {
      await this.client.hiecm({ tenantId: inb.tenantId, facilityId: inb.facilityId }, `m2.${op.toLowerCase()}`, path, { ...result.body, response: { requestId: inb.requestId } }, requestId);
      await this.prisma.hiecmRequest.update({ where: { requestId }, data: { status: 'ANSWERED', answeredAt: this.clock.now() } });
    } catch (e) {
      ok = false;
      error = e instanceof AbdmException ? e.message : (e as Error).name;
      await this.prisma.hiecmRequest.update({ where: { requestId }, data: { status: 'REFUSED', errorCode: e instanceof AbdmException ? e.abdmCode ?? e.kind : 'ERROR', errorMessage: error, answeredAt: this.clock.now() } });
    }
    await this.prisma.inboundRequest.update({ where: { id: inb.id }, data: { status: ok ? 'ANSWERED' : 'ANSWER_FAILED', outcome: result.outcome, answerError: error, answeredAt: this.clock.now() } });
    // The records go only once ABDM has our acknowledgement of the request.
    if (!consentNotice && result.outcome === 'ACKNOWLEDGED') {
      const t = await this.prisma.dataTransfer.findUnique({ where: { hipId_transactionId: { hipId: inb.hipId, transactionId: inb.transactionId! } } });
      if (t) {
        if (ok) await this.jobs.enqueue(TRANSFER_JOB, { transferId: t.id }, { maxAttempts: 5 });
        else await this.prisma.dataTransfer.update({ where: { id: t.id }, data: { status: 'FAILED', reason: 'ABDM did not accept our acknowledgement of the request', completedAt: this.clock.now() } });
      }
    }
  }

  // ---- data request ----------------------------------------------------------------------------

  private async dataRequest(inb: InboundRequest, body: Any): Promise<{ body: Any; outcome: string }> {
    const refuse = (r: { code: string; message: string }, outcome: string, detail?: string) => ({
      body: { hiRequest: { transactionId: inb.transactionId }, error: { code: r.code, message: detail ? `${r.message}: ${detail}` : r.message } }, outcome,
    });
    const hi: Any = body.hiRequest ?? {};
    const range = { from: date(hi.dateRange?.from), to: date(hi.dateRange?.to) };
    const km: Any = hi.keyMaterial ?? {};
    if (typeof hi.consent?.id !== 'string' || !range.from || !range.to) return refuse(REFUSE.badRequest, 'BAD_REQUEST');

    const consent = await this.prisma.consent.findUnique({ where: { artefactId: hi.consent.id } });
    if (!consent || consent.hipId !== inb.hipId) return refuse(REFUSE.unknownConsent, 'UNKNOWN_CONSENT');
    const blocked = consentAllows(asTerms(consent), this.clock.now());
    if (blocked) return refuse(blocked, blocked.code.replace('HIP-', ''));
    if (!rangeWithin({ from: range.from, to: range.to }, consent)) return refuse(REFUSE.outsideRange, 'OUTSIDE_RANGE');
    const url = checkPushUrl(hi.dataPushUrl, this.settings.dataPushHosts);
    if (!url.ok) return refuse(REFUSE.badUrl, 'BAD_PUSH_URL', url.reason);
    try {
      const expiry = date(km.dhPublicKey?.expiry);
      if (String(km.cryptoAlg).toUpperCase() !== 'ECDH' || String(km.curve).toLowerCase() !== 'curve25519') throw new Error('algorithm');
      if (expiry && expiry <= this.clock.now()) throw new Error('key expired');
      if (Buffer.from(String(km.nonce), 'base64').length !== 32) throw new Error('nonce');
      decodePublicKey(String(km.dhPublicKey?.keyValue));
    } catch (e) {
      return refuse(REFUSE.badKey, 'BAD_KEY_MATERIAL', (e as Error).message === 'InvalidPublicKey' ? 'public key' : (e as Error).message);
    }

    const records = await this.records(consent, { from: range.from, to: range.to });
    if (!records.length) return refuse(REFUSE.noRecords, 'NO_RECORDS');
    try {
      await this.prisma.dataTransfer.create({
        data: {
          consentId: consent.id, tenantId: consent.tenantId, facilityId: consent.facilityId, hipId: consent.hipId, patientId: consent.patientId, transactionId: inb.transactionId!,
          status: 'ACKNOWLEDGED', rangeFrom: range.from, rangeTo: range.to, dataPushHost: url.url.host, careContextRefs: [...new Set(records.map((r) => r.careContextRef))],
          sent: [], pageCount: records.length, requestedAt: this.clock.now(),
        },
      });
    } catch (e) {
      if ((e as { code?: string }).code !== 'P2002') throw e;
      return refuse(REFUSE.badRequest, 'DUPLICATE_TRANSACTION', 'this transaction was already requested');
    }
    await this.audit.record({ action: 'transfer.requested', resourceType: 'Consent', resourceId: consent.id, tenantId: consent.tenantId, metadata: { records: records.length, hiu: consent.hiuId } });
    return { body: { hiRequest: { transactionId: inb.transactionId, sessionStatus: 'ACKNOWLEDGED' } }, outcome: 'ACKNOWLEDGED' };
  }

  /** The shareable records of the consent's visits, with the date of the visit they belong to. */
  private async records(consent: Consent, req: { from: Date; to: Date }) {
    const contexts = await this.prisma.careContext.findMany({
      where: { referenceNumber: { in: consent.careContextRefs }, facilityId: consent.facilityId, patientId: consent.patientId, isActive: true },
      include: { documents: { where: SHAREABLE, orderBy: { createdAt: 'asc' } } },
    });
    const opd = new Map((await this.prisma.encounter.findMany({ where: { id: { in: contexts.filter((c) => c.kind === 'OPD').map((c) => c.sourceId) } }, select: { id: true, startedAt: true } })).map((e) => [e.id, e.startedAt]));
    const ipd = new Map((await this.prisma.admission.findMany({ where: { id: { in: contexts.filter((c) => c.kind === 'IPD').map((c) => c.sourceId) } }, select: { id: true, admittedAt: true } })).map((a) => [a.id, a.admittedAt]));
    const all = contexts.flatMap((c) => c.documents.map((d) => ({
      documentId: d.id, hiType: d.hiType as string | null, version: d.version, careContextRef: c.referenceNumber, visitAt: (c.kind === 'OPD' ? opd.get(c.sourceId) : ipd.get(c.sourceId)) ?? c.createdAt,
    })));
    return selectForTransfer(all, asTerms(consent), req);
  }

  // ---- the transfer ----------------------------------------------------------------------------

  async transfer(transferId: string) {
    const t = await this.prisma.dataTransfer.findUnique({ where: { id: transferId }, include: { consent: true } });
    if (!t || t.status !== 'ACKNOWLEDGED') return;
    const inb = await this.prisma.inboundRequest.findFirst({ where: { kind: 'HI_REQUEST', hipId: t.hipId, transactionId: t.transactionId } });
    if (!inb) return this.finish(t, 'FAILED', 'The request was not found');
    const hi: Any = this.crypto.decryptJson<Any>(inb.payloadEnc).hiRequest;
    const url = checkPushUrl(hi.dataPushUrl, this.settings.dataPushHosts);
    if (!url.ok) return this.finish(t, 'FAILED', url.reason);
    const peer = { publicKey: String(hi.keyMaterial.dhPublicKey.keyValue), nonce: String(hi.keyMaterial.nonce) };
    const records = await this.records(t.consent, { from: t.rangeFrom, to: t.rangeTo });
    const attempts = t.attempts + 1;
    await this.prisma.dataTransfer.update({ where: { id: t.id }, data: { attempts, pageCount: records.length } });
    const sent = (t.sent as { documentId: string }[]) ?? [];
    const done = new Set(sent.map((s) => s.documentId));

    for (const [i, rec] of records.entries()) {
      if (done.has(rec.documentId)) continue;
      // Revocation and expiry are honoured at once: checked again before every page, from the database.
      const fresh = await this.prisma.consent.findUniqueOrThrow({ where: { id: t.consentId } });
      const blocked = consentAllows(asTerms(fresh), this.clock.now());
      if (blocked) return this.finish(t, 'FAILED', blocked.message, true);

      const doc = await this.prisma.fhirDocument.findUnique({ where: { id: rec.documentId } });
      if (!doc || doc.supersededAt) continue; // replaced since the request: the newer version is not part of this request
      const content = JSON.stringify(this.fhir.read(doc));
      // keyValue stays the raw point: the transfer schema (M2 page 10) does not describe its encoding, only that it has the
      // requester's shape, and ABDM's example of that shape is a raw point. Readers built on Fidelius accept both forms.
      const own = generateKeyMaterial();
      const page = {
        pageNumber: i, pageCount: records.length, transactionId: t.transactionId,
        entries: [{
          content: encrypt(content, own, peer), media: 'application/fhir+json',
          checksum: createHash('md5').update(content).digest('hex'), careContextReference: rec.careContextRef,
        }],
        keyMaterial: {
          cryptoAlg: 'ECDH', curve: 'Curve25519',
          dhPublicKey: { expiry: new Date(this.clock.now().getTime() + KEY_LIFE_MS).toISOString(), parameters: 'Curve25519/32byte random key', keyValue: own.publicKey },
          nonce: own.nonce,
        },
      };
      try {
        await this.client.pushHealthInformation({ tenantId: t.tenantId, facilityId: t.facilityId }, url.url.toString(), page);
      } catch (e) {
        const upstream = e instanceof AbdmException ? e.upstreamStatus : undefined;
        const refused = upstream !== undefined && upstream >= 400 && upstream < 500 && upstream !== 429;
        const why = `The receiving system did not accept page ${i + 1} of ${records.length}${upstream ? ` (HTTP ${upstream})` : ''}`;
        if (refused || attempts >= MAX_TRANSFER_ATTEMPTS) return this.finish(t, 'FAILED', why, true);
        throw e; // a temporary failure: the queue tries again, continuing after the last page that was accepted
      }
      sent.push({ documentId: rec.documentId, hiType: rec.hiType, version: rec.version } as never);
      await this.prisma.dataTransfer.update({ where: { id: t.id }, data: { sent: sent as unknown as Prisma.InputJsonValue, pagesSent: sent.length } });
    }
    await this.finish(t, 'TRANSFERRED', null, true, records.map((r) => r.careContextRef));
  }

  /** Records the outcome and tells ABDM. TRANSFERRED is written only after every page was accepted. */
  private async finish(t: DataTransfer, status: 'TRANSFERRED' | 'FAILED', reason: string | null, notify = false, refs?: string[]) {
    const now = this.clock.now();
    const claimed = await this.prisma.dataTransfer.updateMany({ where: { id: t.id, status: 'ACKNOWLEDGED' }, data: { status, reason, completedAt: now } });
    if (!claimed.count) return;
    await this.audit.record({ action: `transfer.${status.toLowerCase()}`, resourceType: 'Consent', resourceId: t.consentId, tenantId: t.tenantId, metadata: { reason, pages: t.pageCount } });
    if (!notify) return;
    const contexts = [...new Set(refs ?? t.careContextRefs)];
    const requestId = randomUUID();
    await this.prisma.hiecmRequest.create({ data: { requestId, operation: 'HI_NOTIFY', tenantId: t.tenantId, facilityId: t.facilityId, hipId: t.hipId, patientId: t.patientId, status: 'ACCEPTED', sentAt: now } });
    const consent = await this.prisma.consent.findUniqueOrThrow({ where: { id: t.consentId } });
    try {
      // sessionStatus FAILED and hiStatus ERRORED are not named in the NHA material we hold (it names TRANSFERRED and DELIVERED); to confirm in the sandbox.
      await this.client.hiecm({ tenantId: t.tenantId, facilityId: t.facilityId }, 'm2.hi-notify', '/api/hiecm/data-flow/v3/health-information/notify', {
        notification: {
          consentId: consent.artefactId, transactionId: t.transactionId, doneAt: now.toISOString(), notifier: { type: 'HIP', id: t.hipId },
          statusNotification: {
            sessionStatus: status === 'TRANSFERRED' ? 'TRANSFERRED' : 'FAILED', hipId: t.hipId,
            statusResponses: contexts.map((careContextReference) => ({
              careContextReference, hiStatus: status === 'TRANSFERRED' ? 'DELIVERED' : 'ERRORED', description: status === 'TRANSFERRED' ? 'Data sent successfully' : (reason ?? 'Data could not be sent'),
            })),
          },
        },
      }, requestId);
      await this.prisma.hiecmRequest.update({ where: { requestId }, data: { status: 'ANSWERED', answeredAt: this.clock.now() } });
    } catch (e) {
      await this.prisma.hiecmRequest.update({ where: { requestId }, data: { status: 'REFUSED', errorCode: e instanceof AbdmException ? e.abdmCode ?? e.kind : 'ERROR', errorMessage: e instanceof AbdmException ? e.message : (e as Error).name, answeredAt: this.clock.now() } });
    }
  }

  /** Resolves when queued work has settled (tests). */
  idle() {
    return this.jobs.idle();
  }
}
