import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { randomBytes, randomUUID } from 'node:crypto';
import { AuditService } from '../../audit/audit.service';
import { CLOCK, type Clock } from '../../common/clock';
import { safeErrorSummary } from '../../common/safe-error';
import type { AuthUser, RequestMeta } from '../../common/auth.types';
import { requireFacility } from '../../common/facility-scope';
import { PERMISSIONS } from '../../common/permissions';
import type { HiuConsentArtefact, HiuConsentRequest, HiuDataRequest, Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AbdmClient } from '../client/abdm-client';
import { AbdmException } from '../client/errors';
import { ABDM_MOCK, type MockAbdm } from '../client/mock-transport';
import { FieldCrypto } from '../crypto';
import { generateKeyMaterial } from '../hip/fidelius';
import { AbdmSettings } from '../settings';
import {
  canMove, checkConsentRequest, consentInitBody, dataPushUrl, hiTypeOf, readArtefact, readEntry, transferAllowed,
  type ConsentRequestInput, type PageEntry, type RequestStatus,
} from './hiu-rules';

const MAX_CLOCK_SKEW_MS = 15 * 60_000;
/** How long the key we hand out is offered as valid. */
const KEY_LIFE_MS = 24 * 3600_000;

export type HiuRoute =
  | 'hiu/consent/request/on-init'
  | 'hiu/consent/request/on-status'
  | 'hiu/consent/request/notify'
  | 'hiu/consent/on-fetch'
  | 'hiu/health-information/on-request';

type Any = Record<string, any>;
interface InHeaders { authorization?: string; requestId?: string; hiuId?: string; timestamp?: string; correlationId?: string }

export interface CreateConsentInput extends Omit<ConsentRequestInput, 'rangeFrom' | 'rangeTo' | 'dataEraseAt'> {
  facilityId: string;
  patientId: string;
  rangeFrom: string;
  rangeTo: string;
  dataEraseAt: string;
}

const toDate = (v: string) => new Date(v);

/**
 * Consent requests and record retrieval (NHA M3, HIU side).
 *
 * - A request is written to the database before it is sent, so a fast callback always finds it.
 * - Callbacks can arrive late, twice or out of order: each is stored once by REQUEST-ID and applied only if the
 *   status change is legal (a revoked consent never becomes granted again).
 * - Records come in encrypted at a secret push address. Each is decrypted with a key made for that one request,
 *   checked against its MD5 and parsed as a FHIR bundle, then stored encrypted with our own key.
 * - NHA publishes no way to verify the consent artefact's signature, so it is kept and never shown as verified.
 */
@Injectable()
export class HiuService {
  private readonly logger = new Logger('Hiu');

  constructor(
    private readonly prisma: PrismaService,
    private readonly client: AbdmClient,
    private readonly settings: AbdmSettings,
    private readonly crypto: FieldCrypto,
    private readonly audit: AuditService,
    @Inject(CLOCK) private readonly clock: Clock,
    @Optional() @Inject(ABDM_MOCK) private readonly mock: MockAbdm | null,
  ) {
    // Mock mode only: the simulated ABDM delivers its callbacks, and the simulated HIP its pages, through the real handlers.
    this.mock?.setHiuSink(
      (route, h, body) => this.receive(route as HiuRoute, h, body),
      (token, h, body) => this.receivePush(token, h, body),
    );
  }

  // ---- what the desk does ----------------------------------------------------------------------

  private need(user: AuthUser, p: string) {
    if (!(user.permissions as string[]).includes(p)) throw new ForbiddenException('Insufficient permissions');
  }

  private async hiuOf(facilityId: string) {
    const link = await this.prisma.abdmFacility.findFirst({ where: { facilityId, isActive: true } });
    if (!link) throw new ConflictException({ message: 'This facility is not linked to an ABDM facility id yet', code: 'ABDM_FACILITY_NOT_LINKED' });
    return link;
  }

  async createRequest(user: AuthUser, input: CreateConsentInput) {
    this.need(user, PERMISSIONS.HIU_REQUEST);
    this.settings.assertEnabled();
    const facility = await requireFacility(this.prisma, user, input.facilityId);
    const link = await this.hiuOf(facility.id);
    const patient = await this.prisma.patient.findFirst({ where: { id: input.patientId, tenantId: facility.tenantId, deletedAt: null }, select: { id: true } });
    if (!patient) throw new NotFoundException('Patient not found');
    const address = await this.prisma.patientAbhaAddress.findFirst({
      where: { tenantId: facility.tenantId, patientId: patient.id, unlinkedAt: null }, orderBy: [{ preferred: 'desc' }, { linkedAt: 'desc' }],
    });
    if (!address) throw new ConflictException({ message: 'This patient has no ABHA address. Create or link an ABHA first.', code: 'NO_ABHA_ADDRESS' });
    const abhaAddress = this.crypto.decrypt(address.addressEnc);

    const now = this.clock.now();
    const checked = checkConsentRequest({
      purposeCode: input.purposeCode, hiTypes: input.hiTypes, accessMode: input.accessMode, hipId: input.hipId,
      rangeFrom: toDate(input.rangeFrom), rangeTo: toDate(input.rangeTo), dataEraseAt: toDate(input.dataEraseAt),
    }, now);
    if (!checked.ok) throw new BadRequestException(checked.reason);
    const v = checked.value;

    const initRequestId = randomUUID();
    const row = await this.prisma.hiuConsentRequest.create({
      data: {
        tenantId: facility.tenantId, facilityId: facility.id, hiuId: link.hipId, patientId: patient.id, abhaAddressEnc: this.crypto.encrypt(abhaAddress),
        initRequestId, purposeCode: v.purposeCode, purposeText: v.purposeCode, hiTypes: v.hiTypes, accessMode: v.accessMode,
        rangeFrom: v.rangeFrom, rangeTo: v.rangeTo, dataEraseAt: v.dataEraseAt, hipId: v.hipId ?? null, requesterName: user.fullName, createdById: user.id,
      },
    });
    try {
      await this.client.hiecm({ tenantId: facility.tenantId, facilityId: facility.id }, 'm3.consent-init', '/api/hiecm/consent/v3/request/init',
        consentInitBody({ ...v, abhaAddress, hiuId: link.hipId, hiuName: facility.name, requesterName: user.fullName, requesterId: user.id }), initRequestId);
    } catch (e) {
      await this.prisma.hiuConsentRequest.update({
        where: { id: row.id }, data: { status: 'FAILED', statusChangedAt: this.clock.now(), error: e instanceof AbdmException ? `${e.abdmCode ?? e.kind}: ${e.message}` : 'The request could not be sent' },
      });
      throw e;
    }
    await this.audit.record({ action: 'hiu.consent.requested', resourceType: 'HiuConsentRequest', resourceId: row.id, tenantId: row.tenantId, metadata: { hiTypes: v.hiTypes.join(','), purpose: v.purposeCode } });
    this.mock && (await this.mock.settled());
    return this.view(await this.prisma.hiuConsentRequest.findUniqueOrThrow({ where: { id: row.id }, include: { artefacts: true } }));
  }

  private scope(user: AuthUser): Prisma.HiuConsentRequestWhereInput {
    return { tenantId: user.tenantId!, ...(user.roles.includes('HOSPITAL_ADMIN') ? {} : { facilityId: { in: user.facilityIds } }) };
  }

  async list(user: AuthUser, q: { facilityId?: string; patientId?: string }) {
    this.need(user, PERMISSIONS.HIU_READ);
    const rows = await this.prisma.hiuConsentRequest.findMany({
      where: { ...this.scope(user), ...(q.facilityId ? { facilityId: q.facilityId } : {}), ...(q.patientId ? { patientId: q.patientId } : {}) },
      include: { artefacts: true }, orderBy: { createdAt: 'desc' }, take: 100,
    });
    return { items: rows.map((r) => this.view(r)) };
  }

  async get(user: AuthUser, id: string) {
    this.need(user, PERMISSIONS.HIU_READ);
    const row = await this.prisma.hiuConsentRequest.findFirst({ where: { id, ...this.scope(user) }, include: { artefacts: { include: { dataRequests: { orderBy: { createdAt: 'desc' } } } } } });
    if (!row) throw new NotFoundException('Consent request not found');
    return this.view(row);
  }

  /** Asks ABDM where the request stands (for a callback that did not arrive). The answer comes on on-status. */
  async refresh(user: AuthUser, id: string) {
    this.need(user, PERMISSIONS.HIU_READ);
    const row = await this.prisma.hiuConsentRequest.findFirst({ where: { id, ...this.scope(user) } });
    if (!row) throw new NotFoundException('Consent request not found');
    if (!row.consentRequestId) throw new ConflictException('ABDM has not given this request an id yet');
    await this.client.hiecm({ tenantId: row.tenantId, facilityId: row.facilityId }, 'm3.consent-status', '/api/hiecm/consent/v3/request/status',
      { consentRequestId: row.consentRequestId }, randomUUID(), { 'X-HIU-ID': row.hiuId });
    this.mock && (await this.mock.settled());
    return this.get(user, id);
  }

  /** Asks the HIP, through ABDM, for the records an artefact covers. They arrive later, at the push address. */
  async requestData(user: AuthUser, artefactRowId: string, input: { from?: string; to?: string }) {
    this.need(user, PERMISSIONS.HIU_REQUEST);
    this.settings.assertEnabled();
    const artefact = await this.prisma.hiuConsentArtefact.findFirst({ where: { id: artefactRowId, ...(this.scope(user) as Prisma.HiuConsentArtefactWhereInput) } });
    if (!artefact) throw new NotFoundException('Consent not found');
    const base = this.settings.callbackBaseUrl;
    if (!base) throw new ConflictException({ message: 'ABDM_CALLBACK_BASE_URL is not configured, so records cannot be received', code: 'ABDM_CALLBACK_NOT_CONFIGURED' });
    const from = input.from ? toDate(input.from) : artefact.rangeFrom;
    const to = input.to ? toDate(input.to) : artefact.rangeTo;
    if (!from || !to || Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) throw new BadRequestException('The dates are not valid');
    const refusal = transferAllowed(artefact, { from, to }, this.clock.now());
    if (refusal) throw new ConflictException({ message: refusal, code: 'HIU_CONSENT_NOT_USABLE' });

    const keys = generateKeyMaterial();
    const requestId = randomUUID();
    const pushToken = randomBytes(24).toString('base64url');
    const row = await this.prisma.hiuDataRequest.create({
      data: {
        artefactRowId: artefact.id, tenantId: artefact.tenantId, facilityId: artefact.facilityId, hiuId: (await this.hiuOf(artefact.facilityId)).hipId, requestedById: user.id,
        requestId, pushToken, rangeFrom: from, rangeTo: to, privateKeyEnc: this.crypto.encrypt(keys.privateKey), nonce: keys.nonce,
      },
    });
    try {
      await this.client.hiecm({ tenantId: row.tenantId, facilityId: row.facilityId }, 'm3.hi-request', '/api/hiecm/data-flow/v3/health-information/request', {
        hiRequest: {
          consent: { id: artefact.artefactId },
          dateRange: { from: from.toISOString(), to: to.toISOString() },
          dataPushUrl: dataPushUrl(base, pushToken),
          keyMaterial: {
            // keyValue: X.509 SubjectPublicKeyInfo, as the schema text says. ABDM's own example is a raw point; see docs/abdm/m3-hiu-implementation.md (open point 1).
            cryptoAlg: 'ECDH', curve: 'curve25519',
            dhPublicKey: { expiry: new Date(this.clock.now().getTime() + KEY_LIFE_MS).toISOString(), parameters: 'Curve25519/32byte random key', keyValue: keys.publicKeySpki },
            nonce: keys.nonce,
          },
        },
      }, requestId, { 'X-HIU-ID': row.hiuId });
    } catch (e) {
      await this.end(row.id, 'FAILED', e instanceof AbdmException ? `${e.abdmCode ?? e.kind}: ${e.message}` : 'The request could not be sent');
      throw e;
    }
    await this.audit.record({ action: 'hiu.data.requested', resourceType: 'HiuConsentArtefact', resourceId: artefact.id, tenantId: artefact.tenantId });
    this.mock && (await this.mock.settled());
    return this.dataRequestView(await this.prisma.hiuDataRequest.findUniqueOrThrow({ where: { id: row.id }, include: { records: { select: { id: true, careContextReference: true, hiType: true, checksumOk: true, receivedAt: true, pageNumber: true } } } }));
  }

  async dataRequest(user: AuthUser, id: string) {
    this.need(user, PERMISSIONS.HIU_READ);
    const row = await this.prisma.hiuDataRequest.findFirst({
      where: { id, tenantId: user.tenantId!, ...(user.roles.includes('HOSPITAL_ADMIN') ? {} : { facilityId: { in: user.facilityIds } }) },
      include: { records: { select: { id: true, careContextReference: true, hiType: true, checksumOk: true, receivedAt: true, pageNumber: true }, orderBy: { pageNumber: 'asc' } } },
    });
    if (!row) throw new NotFoundException('Request not found');
    return this.dataRequestView(row);
  }

  /** One received record, decrypted for display. Every read is audited. */
  async record(user: AuthUser, dataRequestId: string, recordId: string, meta: RequestMeta = {}) {
    this.need(user, PERMISSIONS.HIU_READ);
    const rec = await this.prisma.hiuRecord.findFirst({
      where: { id: recordId, dataRequestId, tenantId: user.tenantId!, dataRequest: user.roles.includes('HOSPITAL_ADMIN') ? {} : { facilityId: { in: user.facilityIds } } },
    });
    if (!rec) throw new NotFoundException('Record not found');
    await this.audit.record({ action: 'hiu.record.read', resourceType: 'HiuRecord', resourceId: rec.id, tenantId: rec.tenantId, userId: user.id }, meta);
    return { id: rec.id, careContextReference: rec.careContextReference, hiType: rec.hiType, media: rec.media, content: JSON.parse(this.crypto.decrypt(rec.contentEnc)) as unknown };
  }

  // ---- views -----------------------------------------------------------------------------------

  private view(r: HiuConsentRequest & { artefacts?: (HiuConsentArtefact & { dataRequests?: HiuDataRequest[] })[] }) {
    return {
      id: r.id, facilityId: r.facilityId, patientId: r.patientId, status: r.status, purposeCode: r.purposeCode, hiTypes: r.hiTypes, accessMode: r.accessMode,
      rangeFrom: r.rangeFrom, rangeTo: r.rangeTo, dataEraseAt: r.dataEraseAt, consentRequestId: r.consentRequestId, error: r.error, createdAt: r.createdAt, statusChangedAt: r.statusChangedAt,
      artefacts: (r.artefacts ?? []).map((a) => ({
        id: a.id, artefactId: a.artefactId, status: a.status, hipId: a.hipId, hipName: a.hipName, hiTypes: a.hiTypes, rangeFrom: a.rangeFrom, rangeTo: a.rangeTo, expiresAt: a.expiresAt,
        // NHA publishes no way to verify the signature: it is kept, and never reported as verified.
        signature: a.signatureEnc ? 'UNVERIFIED' : null,
        dataRequests: (a.dataRequests ?? []).map((d) => ({ id: d.id, status: d.status, pagesReceived: d.pagesReceived, pageCount: d.pageCount, reason: d.reason, createdAt: d.createdAt, completedAt: d.completedAt })),
      })),
    };
  }

  private dataRequestView(d: HiuDataRequest & { records?: { id: string; careContextReference: string; hiType: string | null; checksumOk: boolean; receivedAt: Date; pageNumber: number }[] }) {
    return {
      id: d.id, artefactId: d.artefactRowId, status: d.status, transactionId: d.transactionId, rangeFrom: d.rangeFrom, rangeTo: d.rangeTo, pagesReceived: d.pagesReceived,
      pageCount: d.pageCount, reason: d.reason, createdAt: d.createdAt, completedAt: d.completedAt, records: d.records ?? [],
    };
  }

  // ---- callbacks from ABDM ---------------------------------------------------------------------

  async receive(route: HiuRoute, h: InHeaders, body: unknown) {
    this.settings.assertEnabled();
    const started = Date.now();
    const log = (errorCode?: string, link?: { facilityId: string; tenantId: string }) =>
      this.prisma.abdmLog.create({
        data: {
          direction: 'IN', operation: `m3.inbound.${route}`, environment: this.settings.mode, requestId: h.requestId ?? 'none', correlationId: h.correlationId,
          tenantId: link?.tenantId, facilityId: link?.facilityId, httpStatus: errorCode ? 400 : 200, errorCode, durationMs: Date.now() - started,
        },
      });
    if (!/^Bearer \S+/i.test(h.authorization ?? '')) { await log('NO_TOKEN'); throw new BadRequestException('Missing bearer token'); }
    if (!h.requestId || !/^[\w-]{8,80}$/.test(h.requestId)) { await log('NO_REQUEST_ID'); throw new BadRequestException('Missing REQUEST-ID'); }
    const sentAt = Date.parse(h.timestamp ?? '');
    if (Number.isNaN(sentAt) || Math.abs(this.clock.now().getTime() - sentAt) > MAX_CLOCK_SKEW_MS) { await log('BAD_TIMESTAMP'); throw new BadRequestException('TIMESTAMP is missing or outside the accepted window'); }
    if (!body || typeof body !== 'object') { await log('INVALID_BODY'); throw new BadRequestException('Invalid body'); }
    const link = typeof h.hiuId === 'string' ? await this.prisma.abdmFacility.findFirst({ where: { hipId: h.hiuId, isActive: true } }) : null;
    if (!link) { await log('UNKNOWN_FACILITY'); throw new NotFoundException('Facility not served'); }

    // The same REQUEST-ID twice is handled once.
    try {
      await this.prisma.abdmCallback.create({ data: { requestId: h.requestId, type: `m3:${route}`, tenantId: link.tenantId, facilityId: link.facilityId, status: 'PROCESSING' } });
    } catch (e) {
      if ((e as { code?: string }).code !== 'P2002') throw e;
      await log('DUPLICATE', link);
      return;
    }
    try {
      await this.apply(route, { tenantId: link.tenantId, facilityId: link.facilityId, hiuId: link.hipId }, h.requestId, body as Any);
      await this.prisma.abdmCallback.update({ where: { requestId: h.requestId }, data: { status: 'PROCESSED' } });
      await log(undefined, link);
    } catch (e) {
      await this.prisma.abdmCallback.update({ where: { requestId: h.requestId }, data: { status: 'FAILED', error: safeErrorSummary(e) } });
      await log('HANDLER_ERROR', link);
      this.logger.error(`M3 callback ${route} failed: ${safeErrorSummary(e)}`);
    }
  }

  private apply(route: HiuRoute, at: { tenantId: string; facilityId: string; hiuId: string }, requestId: string, b: Any) {
    switch (route) {
      case 'hiu/consent/request/on-init': return this.onInit(at, b);
      case 'hiu/consent/request/on-status': return this.onStatus(at, b);
      case 'hiu/consent/request/notify': return this.onNotify(at, requestId, b);
      case 'hiu/consent/on-fetch': return this.onFetch(at, b);
      case 'hiu/health-information/on-request': return this.onDataRequest(at, b);
    }
  }

  /** Moves a request forward if the change is legal; returns whether it moved. */
  private async moveRequest(row: HiuConsentRequest, to: RequestStatus, extra: Prisma.HiuConsentRequestUpdateInput = {}) {
    if (!canMove(row.status as RequestStatus, to)) return false;
    const moved = await this.prisma.hiuConsentRequest.updateMany({ where: { id: row.id, status: row.status }, data: { status: to, statusChangedAt: this.clock.now(), ...(extra as object) } });
    return moved.count > 0;
  }

  private async onInit(at: { tenantId: string; facilityId: string }, b: Any) {
    const row = typeof b.response?.requestId === 'string' ? await this.prisma.hiuConsentRequest.findFirst({ where: { initRequestId: b.response.requestId, facilityId: at.facilityId } }) : null;
    if (!row) return;
    if (b.error?.code || b.error?.message) {
      await this.moveRequest(row, 'FAILED', { error: `${b.error.code ?? 'ERROR'}: ${b.error.message ?? ''}`.trim() });
      return;
    }
    const id = b.consentRequest?.id;
    if (typeof id !== 'string' || !id) return;
    if (row.status === 'SENT') {
      try {
        await this.prisma.hiuConsentRequest.updateMany({ where: { id: row.id, status: 'SENT' }, data: { consentRequestId: id, status: 'REQUESTED', statusChangedAt: this.clock.now() } });
      } catch (e) {
        if ((e as { code?: string }).code !== 'P2002') throw e;
      }
    } else if (!row.consentRequestId) {
      // The outcome arrived before the id (callbacks out of order): keep the id, leave the status.
      await this.prisma.hiuConsentRequest.updateMany({ where: { id: row.id, consentRequestId: null }, data: { consentRequestId: id } });
    }
  }

  private async onStatus(at: { facilityId: string }, b: Any) {
    const row = typeof b.consentRequest?.id === 'string' ? await this.prisma.hiuConsentRequest.findFirst({ where: { consentRequestId: b.consentRequest.id, facilityId: at.facilityId } }) : null;
    if (!row) return;
    const status = String(b.consentRequest?.status ?? '').toUpperCase();
    if (['DENIED', 'EXPIRED', 'REVOKED'].includes(status)) await this.moveRequest(row, status as RequestStatus);
  }

  private async onNotify(at: { tenantId: string; facilityId: string; hiuId: string }, requestId: string, b: Any) {
    const n: Any = b.notification ?? {};
    const row = typeof n.consentRequestId === 'string' ? await this.prisma.hiuConsentRequest.findFirst({ where: { consentRequestId: n.consentRequestId, facilityId: at.facilityId } }) : null;
    if (!row) return;
    const status = String(n.status ?? '').toUpperCase();
    const ids: string[] = Array.isArray(n.consentArtefacts) ? n.consentArtefacts.map((a: Any) => String(a?.id ?? '')).filter(Boolean) : [];

    if (status === 'GRANTED') {
      // One request can produce several artefacts (one per HIP): all are kept, each is fetched on its own.
      for (const artefactId of ids) {
        try {
          await this.prisma.hiuConsentArtefact.create({ data: { requestRowId: row.id, tenantId: row.tenantId, facilityId: row.facilityId, artefactId } });
        } catch (e) {
          if ((e as { code?: string }).code !== 'P2002') throw e;
        }
      }
      await this.moveRequest(row, 'GRANTED');
    } else if (status === 'REVOKED') {
      await this.prisma.hiuConsentArtefact.updateMany({
        where: { requestRowId: row.id, artefactId: { in: ids }, status: { in: ['GRANTED', 'NOTIFIED'] } }, data: { status: 'REVOKED', statusChangedAt: this.clock.now() },
      });
      await this.moveRequest(row, 'REVOKED');
    } else if (status === 'DENIED' || status === 'EXPIRED') {
      await this.moveRequest(row, status as RequestStatus);
      if (status === 'EXPIRED') {
        await this.prisma.hiuConsentArtefact.updateMany({ where: { requestRowId: row.id, status: { in: ['GRANTED', 'NOTIFIED'] } }, data: { status: 'EXPIRED', statusChangedAt: this.clock.now() } });
      }
    }
    await this.audit.record({ action: `hiu.consent.${status.toLowerCase()}`, resourceType: 'HiuConsentRequest', resourceId: row.id, tenantId: row.tenantId });

    // Acknowledge (one entry per artefact), then ask for what each artefact allows. A failure here is logged and
    // can be retried from the screen; it never undoes what was stored above.
    const ctx = { tenantId: row.tenantId, facilityId: row.facilityId };
    if (ids.length) {
      await this.safely(() => this.client.hiecm(ctx, 'm3.consent-on-notify', '/api/hiecm/consent/v3/request/hiu/on-notify',
        { acknowledgement: ids.map((consentId) => ({ status: 'OK', consentId })), response: { requestId } }, randomUUID()));
    }
    if (status === 'GRANTED') {
      for (const artefactId of ids) await this.safely(() => this.fetchArtefact(ctx, row.hiuId, artefactId));
    }
  }

  private fetchArtefact(ctx: { tenantId: string; facilityId: string }, hiuId: string, artefactId: string) {
    return this.client.hiecm(ctx, 'm3.consent-fetch', '/api/hiecm/consent/v3/fetch', { consentId: artefactId }, randomUUID(), { 'X-HIU-ID': hiuId });
  }

  private async safely(fn: () => Promise<unknown>) {
    try {
      await fn();
    } catch (e) {
      this.logger.warn(`ABDM call failed: ${safeErrorSummary(e)}`);
    }
  }

  private async onFetch(at: { facilityId: string; hiuId: string }, b: Any) {
    const detail = b.consent?.consentDetail;
    const artefactId = typeof detail?.consentId === 'string' ? detail.consentId : null;
    const artefact = artefactId ? await this.prisma.hiuConsentArtefact.findFirst({ where: { artefactId, facilityId: at.facilityId }, include: { request: true } }) : null;
    if (!artefact || b.error?.code) return;
    const read = readArtefact(b.consent, { artefactId: artefact.artefactId, hiuId: at.hiuId, abhaAddress: this.crypto.decrypt(artefact.request.abhaAddressEnc), hiTypes: artefact.request.hiTypes });
    if (!read.ok) {
      // Stored nothing: an artefact that is not what we asked for must not unlock records.
      await this.audit.record({ action: 'hiu.artefact.rejected', resourceType: 'HiuConsentArtefact', resourceId: artefact.id, tenantId: artefact.tenantId, metadata: { reason: read.reason } });
      return;
    }
    const t = read.value;
    // Never moves back from REVOKED or EXPIRED, and never turns an ended consent into a granted one.
    const mayChange = artefact.status === 'NOTIFIED' || (artefact.status === 'GRANTED' && (t.status === 'REVOKED' || t.status === 'EXPIRED'));
    if (!mayChange) return;
    await this.prisma.hiuConsentArtefact.update({
      where: { id: artefact.id },
      data: {
        status: t.status, detailEnc: this.crypto.encryptJson(detail), signatureEnc: typeof b.consent.signature === 'string' ? this.crypto.encrypt(b.consent.signature) : null,
        hipId: t.hipId, hipName: t.hipName, hiTypes: t.hiTypes, rangeFrom: t.rangeFrom, rangeTo: t.rangeTo, expiresAt: t.expiresAt, fetchedAt: this.clock.now(), statusChangedAt: this.clock.now(),
      },
    });
  }

  private async onDataRequest(at: { facilityId: string }, b: Any) {
    const row = typeof b.response?.requestId === 'string' ? await this.prisma.hiuDataRequest.findFirst({ where: { requestId: b.response.requestId, facilityId: at.facilityId } }) : null;
    if (!row) return;
    if (b.error?.code || b.error?.message) {
      await this.end(row.id, 'FAILED', `${b.error.code ?? 'ERROR'}: ${b.error.message ?? ''}`.trim());
      return;
    }
    const transactionId = b.hiRequest?.transactionId;
    if (typeof transactionId !== 'string' || !transactionId) return;
    // Records may already have arrived (the push can beat this callback); only a request still SENT moves to ACKNOWLEDGED.
    try {
      await this.prisma.hiuDataRequest.updateMany({ where: { id: row.id, transactionId: null }, data: { transactionId } });
      await this.prisma.hiuDataRequest.updateMany({ where: { id: row.id, status: 'SENT' }, data: { status: 'ACKNOWLEDGED' } });
    } catch (e) {
      if ((e as { code?: string }).code !== 'P2002') throw e;
    }
  }

  /** Ends a request and drops our one-time key: without it nothing more can be decrypted. */
  private async end(id: string, status: 'FAILED' | 'RECEIVED', reason?: string) {
    await this.prisma.hiuDataRequest.updateMany({
      where: { id, status: { in: ['SENT', 'ACKNOWLEDGED', 'RECEIVING'] } }, data: { status, reason: reason ?? null, privateKeyEnc: null, completedAt: this.clock.now() },
    });
  }

  // ---- records from the HIP --------------------------------------------------------------------

  /**
   * A page of records pushed by the HIP. The secret in the address says which request it belongs to; the page
   * must also name that request's transaction. Any page that fails a check is refused whole and ends the transfer.
   */
  async receivePush(token: string, h: { authorization?: string; correlationId?: string }, body: unknown) {
    this.settings.assertEnabled();
    if (!/^Bearer \S+/i.test(h.authorization ?? '')) throw new BadRequestException('Missing bearer token');
    const row = /^[\w-]{20,64}$/.test(token) ? await this.prisma.hiuDataRequest.findUnique({ where: { pushToken: token }, include: { artefact: { include: { request: true } } } }) : null;
    if (!row) throw new NotFoundException('Unknown transfer');
    const b = (body && typeof body === 'object' ? body : {}) as Any;
    if (typeof b.transactionId !== 'string' || !b.transactionId) throw new BadRequestException('transactionId is missing');
    if (row.transactionId && row.transactionId !== b.transactionId) throw new BadRequestException('transactionId does not match this transfer');
    if (!['SENT', 'ACKNOWLEDGED', 'RECEIVING'].includes(row.status) || !row.privateKeyEnc) throw new ConflictException('This transfer is closed');
    const peerKey = b.keyMaterial?.dhPublicKey?.keyValue;
    const peerNonce = b.keyMaterial?.nonce;
    const entries: PageEntry[] = Array.isArray(b.entries) ? b.entries : [];
    if (typeof peerKey !== 'string' || typeof peerNonce !== 'string' || !entries.length) throw new BadRequestException('The page has no key material or entries');
    if (entries.length > 50) throw new BadRequestException('Too many entries in one page');
    // Refused if the consent ended or was revoked while the transfer was running.
    const stop = transferAllowed(row.artefact, { from: row.rangeFrom, to: row.rangeTo }, this.clock.now());
    if (stop) {
      await this.end(row.id, 'FAILED', stop);
      throw new ConflictException(stop);
    }

    const own = { privateKey: this.crypto.decrypt(row.privateKeyEnc), nonce: row.nonce };
    const read = entries.map((e) => readEntry(e, own, { publicKey: peerKey, nonce: peerNonce }));
    const failed = read.find((r) => !r.ok);
    if (failed && !failed.ok) {
      await this.end(row.id, 'FAILED', failed.reason);
      await this.notifyEnd(row, 'FAILED', read.map((r) => ({ ref: r.careContextReference, ok: r.ok, description: r.ok ? 'Data received successfully' : r.reason })));
      throw new BadRequestException(failed.reason);
    }

    const pageNumber = Number.isInteger(b.pageNumber) ? (b.pageNumber as number) : 0;
    const pageCount = Number.isInteger(b.pageCount) && b.pageCount > 0 ? (b.pageCount as number) : 1;
    for (const r of read) {
      if (!r.ok) continue;
      try {
        await this.prisma.hiuRecord.create({
          data: {
            dataRequestId: row.id, tenantId: row.tenantId, patientId: row.artefact.request.patientId, careContextReference: r.careContextReference, pageNumber,
            hiType: hiTypeOf(r.content), media: r.media, contentEnc: this.crypto.encrypt(r.content), checksumOk: true,
          },
        });
      } catch (e) {
        if ((e as { code?: string }).code !== 'P2002') throw e; // the same page again: kept once
      }
    }
    const pagesReceived = (await this.prisma.hiuRecord.findMany({ where: { dataRequestId: row.id }, distinct: ['pageNumber'], select: { pageNumber: true } })).length;
    const complete = pagesReceived >= pageCount;
    await this.prisma.hiuDataRequest.update({
      where: { id: row.id }, data: { transactionId: row.transactionId ?? b.transactionId, pageCount, pagesReceived, status: 'RECEIVING' },
    });
    if (complete) {
      await this.end(row.id, 'RECEIVED');
      const all = await this.prisma.hiuRecord.findMany({ where: { dataRequestId: row.id }, select: { careContextReference: true } });
      await this.notifyEnd({ ...row, transactionId: row.transactionId ?? b.transactionId }, 'RECEIVED', [...new Set(all.map((a) => a.careContextReference))].map((ref) => ({ ref, ok: true, description: 'Data received successfully' })));
      await this.audit.record({ action: 'hiu.data.received', resourceType: 'HiuDataRequest', resourceId: row.id, tenantId: row.tenantId, metadata: { pages: pagesReceived } });
    }
  }

  /** Tells ABDM how the transfer ended on our side (RECEIVED or FAILED). */
  private async notifyEnd(
    row: HiuDataRequest & { artefact: HiuConsentArtefact },
    outcome: 'RECEIVED' | 'FAILED',
    contexts: { ref: string; ok: boolean; description: string }[],
  ) {
    if (!row.transactionId) return;
    await this.safely(() => this.client.hiecm({ tenantId: row.tenantId, facilityId: row.facilityId }, 'm3.hi-notify', '/api/hiecm/data-flow/v3/health-information/notify', {
      notification: {
        consentId: row.artefact.artefactId, transactionId: row.transactionId, doneAt: this.clock.now().toISOString(), notifier: { type: 'HIU', id: row.hiuId },
        statusNotification: {
          sessionStatus: outcome, hipId: row.artefact.hipId ?? '',
          statusResponses: contexts.map((c) => ({ careContextReference: c.ref, hiStatus: c.ok ? 'OK' : 'ERRORED', description: c.description })),
        },
      },
    }, randomUUID()));
  }
}
