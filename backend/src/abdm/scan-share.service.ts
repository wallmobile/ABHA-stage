import { BadRequestException, ConflictException, GoneException, Inject, Injectable, Logger, NotFoundException, OnApplicationBootstrap } from '@nestjs/common';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import type { AuthUser, RequestMeta } from '../common/auth.types';
import { CLOCK, type Clock } from '../common/clock';
import { canAccessFacility, requireFacility } from '../common/facility-scope';
import { isUnique, tenantOf } from '../common/http';
import { localParts } from '../common/local-time';
import { pageArgs, type PageQuery } from '../common/tenant-scope';
import type { AbdmCallback, Prisma, ScanShareRequest } from '../generated/prisma/client';
import { mintUhid, normalizeName } from '../patients/uhid';
import { PrismaService } from '../prisma/prisma.service';
import { AbhaService } from './abha.service';
import { AbdmClient } from './client/abdm-client';
import { FieldCrypto } from './crypto';
import { dateOfBirthFrom, formatAbhaNumber, mapGender } from './profile';
import { AbdmSettings } from './settings';

const optionalText = z.union([z.string(), z.number()]).nullish().transform((v) => (v === null || v === undefined || v === '' ? null : String(v).trim()));

/** Body of POST /api/v3/hip/patient/share as published. Unknown extra fields are ignored, not rejected. */
const shareSchema = z.object({
  intent: z.literal('PROFILE_SHARE'),
  metaData: z.object({ hipId: z.string().min(1), context: z.string().regex(/^[A-Za-z0-9]{1,20}$/) }),
  profile: z.object({
    patient: z.object({
      abhaNumber: optionalText,
      abhaAddress: z.string().min(3).max(100),
      name: z.string().min(1).max(200),
      gender: optionalText,
      dayOfBirth: optionalText,
      monthOfBirth: optionalText,
      yearOfBirth: optionalText,
      phoneNumber: optionalText,
      address: z.object({ line: optionalText, district: optionalText, state: optionalText, pincode: optionalText }).nullish(),
    }),
  }),
});

export interface SharedProfile {
  abhaNumber: string | null;
  abhaAddress: string;
  fullName: string;
  gender: 'MALE' | 'FEMALE' | 'OTHER' | 'UNDISCLOSED';
  genderCode: string | null;
  dateOfBirth: string | null;
  yearOfBirth: number | null;
  phone: string | null;
  address: string | null;
}

const MAX_CLOCK_SKEW_MS = 15 * 60_000;
const select = { id: true, uhid: true, fullName: true } as const;

interface HistoryEntry {
  at: string;
  event: string;
  by?: string;
}

@Injectable()
export class ScanShareService implements OnApplicationBootstrap {
  private readonly logger = new Logger('ScanShare');
  private readonly running = new Set<Promise<void>>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly client: AbdmClient,
    private readonly crypto: FieldCrypto,
    private readonly settings: AbdmSettings,
    private readonly abha: AbhaService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** Callbacks accepted but not finished before a restart are picked up again while their token window is open. */
  async onApplicationBootstrap() {
    if (this.settings.disabledReason) return;
    const stale = await this.prisma.abdmCallback
      .findMany({ where: { status: { in: ['RECEIVED', 'PROCESSING'] }, createdAt: { gt: new Date(this.clock.now().getTime() - 3_600_000) } } })
      .catch(() => [] as AbdmCallback[]);
    for (const c of stale) {
      await this.prisma.abdmCallback.update({ where: { id: c.id }, data: { status: 'RECEIVED' } });
      this.schedule(c.id);
    }
  }

  /** Resolves once background processing has finished (used by tests). */
  async idle() {
    while (this.running.size) await Promise.all([...this.running]);
  }

  // ---- inbound -------------------------------------------------------------------------------

  /**
   * Validates and stores a share, then returns so ABDM gets its 200 immediately.
   * NHA does not publish keys to verify the callback token, so this cannot prove the caller is ABDM.
   */
  async receive(headers: { authorization?: string; requestId?: string; hipId?: string; timestamp?: string; correlationId?: string }, body: unknown) {
    this.settings.assertEnabled();
    const started = Date.now();
    const { requestId, hipId } = headers;
    if (!/^Bearer \S+/i.test(headers.authorization ?? '')) throw new BadRequestException('Missing bearer token');
    if (!requestId || !/^[\w-]{8,80}$/.test(requestId) || !hipId) throw new BadRequestException('Missing REQUEST-ID or X-HIP-ID');
    const sentAt = Date.parse(headers.timestamp ?? '');
    if (Number.isNaN(sentAt) || Math.abs(this.clock.now().getTime() - sentAt) > MAX_CLOCK_SKEW_MS) {
      throw new BadRequestException('TIMESTAMP is missing or outside the accepted window');
    }

    const link = await this.prisma.abdmFacility.findFirst({ where: { hipId, isActive: true } });
    const facility = link
      ? await this.prisma.facility.findFirst({
          where: { id: link.facilityId, isActive: true, deletedAt: null, tenant: { status: 'ACTIVE', deletedAt: null } },
        })
      : null;
    const log = (errorCode?: string) =>
      this.prisma.abdmLog.create({
        data: {
          direction: 'IN', operation: 'share.callback', environment: this.settings.mode, requestId, correlationId: headers.correlationId,
          tenantId: facility?.tenantId, facilityId: facility?.id, httpStatus: errorCode ? 400 : 200, errorCode, durationMs: Date.now() - started,
        },
      });
    if (!facility) {
      await log('UNKNOWN_FACILITY');
      throw new NotFoundException('Facility not served');
    }

    const parsed = shareSchema.safeParse(body);
    if (!parsed.success || parsed.data.metaData.hipId !== hipId) {
      await log('INVALID_BODY');
      throw new BadRequestException('Invalid share request');
    }
    const counter = await this.prisma.abdmCounter.findFirst({ where: { facilityId: facility.id, code: parsed.data.metaData.context, isActive: true } });
    if (!counter) {
      await log('UNKNOWN_COUNTER');
      throw new BadRequestException('Unknown counter');
    }

    let callback: AbdmCallback;
    try {
      callback = await this.prisma.abdmCallback.create({
        data: { requestId, type: 'PROFILE_SHARE', tenantId: facility.tenantId, facilityId: facility.id, payloadEnc: this.crypto.encryptJson(parsed.data) },
      });
    } catch (e) {
      if (!isUnique(e)) throw e;
      await log('DUPLICATE');
      return; // already accepted once: acknowledge again, do nothing
    }
    await log();
    this.schedule(callback.id);
  }

  private schedule(callbackId: string) {
    const job: Promise<void> = new Promise<void>((resolve) => setImmediate(resolve))
      .then(() => this.process(callbackId))
      .catch(async (e: Error) => {
        this.logger.error(`Share ${callbackId} failed: ${e.name}`);
        await this.prisma.abdmCallback.update({ where: { id: callbackId }, data: { status: 'FAILED', error: e.name } }).catch(() => undefined);
      })
      .finally(() => this.running.delete(job));
    this.running.add(job);
  }

  private async process(callbackId: string) {
    const claimed = await this.prisma.abdmCallback.updateMany({ where: { id: callbackId, status: 'RECEIVED' }, data: { status: 'PROCESSING' } });
    if (claimed.count !== 1) return;
    const callback = await this.prisma.abdmCallback.findUniqueOrThrow({ where: { id: callbackId } });
    const payload = this.crypto.decryptJson<z.infer<typeof shareSchema>>(callback.payloadEnc!);
    const profile = this.toSharedProfile(payload.profile.patient);
    const counterCode = payload.metaData.context;
    const facility = await this.prisma.facility.findUniqueOrThrow({ where: { id: callback.facilityId } });
    const now = this.clock.now();
    const day = new Date(`${localParts(now, facility.timezone).date}T00:00:00Z`);
    const addressHash = this.crypto.index(profile.abhaAddress);

    const entry = await this.prisma.$transaction(async (tx) => {
      // One share at a time per hospital: prevents duplicate patients and duplicate token numbers.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`scan-share:${facility.tenantId}`}))`;

      const active = await tx.scanShareRequest.findFirst({
        where: { facilityId: facility.id, counterCode, addressHash, closedAt: null, expiresAt: { gt: now }, environment: this.settings.mode },
      });
      if (active) {
        // Same person, same counter, still queued: keep the queue entry and its token.
        return tx.scanShareRequest.update({
          where: { id: active.id },
          data: { lastRequestId: callback.requestId, ackStatus: 'PENDING', history: this.append(active, 'scanned-again') },
        });
      }

      const match = await this.match(tx, facility.tenantId, profile);
      let patientId = match.patientId;
      let newPatient = false;
      if (patientId) {
        // The share is self-declared, so it never marks anything verified and never edits demographics.
        await this.abha.setAddress(tx, facility.tenantId, patientId, profile.abhaAddress, false, this.settings.mode);
      } else if (!match.uncertain) {
        patientId = await this.registerFromShare(tx, facility, profile);
        newPatient = true;
      }

      const last = await tx.scanShareRequest.aggregate({ where: { facilityId: facility.id, counterCode, tokenDate: day }, _max: { tokenNumber: true } });
      return tx.scanShareRequest.create({
        data: {
          tenantId: facility.tenantId, facilityId: facility.id, counterCode, status: patientId ? 'REGISTERED' : 'NEEDS_REVIEW',
          profileEnc: this.crypto.encryptJson(profile), addressHash, patientId, newPatient,
          tokenNumber: (last._max.tokenNumber ?? 0) + 1, tokenDate: day,
          expiresAt: new Date(now.getTime() + this.settings.shareTokenExpirySeconds * 1000),
          lastRequestId: callback.requestId, environment: this.settings.mode,
          history: [{ at: now.toISOString(), event: newPatient ? 'registered-new' : patientId ? 'matched-existing' : 'needs-review' }],
        },
      });
    });

    await this.prisma.abdmCallback.update({ where: { id: callbackId }, data: { status: 'PROCESSED', payloadEnc: null, shareRequestId: entry.id } });
    await this.audit.record({
      action: 'scanshare.received', resourceType: 'ScanShareRequest', resourceId: entry.id, tenantId: facility.tenantId,
      metadata: { counter: counterCode, status: entry.status },
    });
    await this.acknowledge(entry);
  }

  private async acknowledge(entry: ScanShareRequest) {
    const profile = this.crypto.decryptJson<SharedProfile>(entry.profileEnc);
    try {
      await this.client.onShare(
        { tenantId: entry.tenantId, facilityId: entry.facilityId, correlationId: entry.lastRequestId },
        {
          acknowledgement: {
            status: 'SUCCESS',
            abhaAddress: profile.abhaAddress,
            profile: { context: entry.counterCode, tokenNumber: String(entry.tokenNumber), expiry: this.settings.shareTokenExpirySeconds },
          },
          response: { requestId: entry.lastRequestId },
        },
      );
      await this.prisma.scanShareRequest.update({ where: { id: entry.id }, data: { ackStatus: 'SENT', ackError: null } });
    } catch (e) {
      await this.prisma.scanShareRequest.update({ where: { id: entry.id }, data: { ackStatus: 'FAILED', ackError: (e as Error).message.slice(0, 200) } });
    }
  }

  private toSharedProfile(p: z.infer<typeof shareSchema>['profile']['patient']): SharedProfile {
    const dob = dateOfBirthFrom(p as unknown as Record<string, unknown>);
    const address = [p.address?.line, p.address?.district, p.address?.state, p.address?.pincode].filter(Boolean).join(', ');
    const digits = p.phoneNumber?.replace(/[^\d+]/g, '') ?? '';
    return {
      abhaNumber: p.abhaNumber ? formatAbhaNumber(p.abhaNumber) : null,
      abhaAddress: p.abhaAddress.trim().toLowerCase(),
      fullName: p.name.trim().replace(/\s+/g, ' '),
      gender: mapGender(p.gender) ?? 'UNDISCLOSED',
      genderCode: p.gender,
      ...dob,
      phone: /^\+?\d{7,15}$/.test(digits) ? digits : null,
      address: address || null,
    };
  }

  /**
   * Certain: the ABHA number or address is already linked here. Uncertain: someone merely looks alike, or the
   * share lacks what a new record needs; staff then make one choice. Otherwise: a new patient.
   */
  private async match(tx: Prisma.TransactionClient, tenantId: string, p: SharedProfile): Promise<{ patientId: string | null; uncertain: boolean }> {
    const numberHash = p.abhaNumber ? this.crypto.index(p.abhaNumber) : null;
    const live = async (id: string) => (await tx.patient.count({ where: { id, tenantId, deletedAt: null } })) === 1;
    if (numberHash) {
      const link = await tx.patientAbha.findFirst({ where: { tenantId, abhaNumberHash: numberHash } });
      if (link && (await live(link.patientId))) {
        const clash = await tx.patientAbhaAddress.findFirst({
          where: { tenantId, addressHash: this.crypto.index(p.abhaAddress), unlinkedAt: null, NOT: { patientId: link.patientId } },
        });
        return clash ? { patientId: null, uncertain: true } : { patientId: link.patientId, uncertain: false };
      }
    }
    const address = await tx.patientAbhaAddress.findFirst({ where: { tenantId, addressHash: this.crypto.index(p.abhaAddress), unlinkedAt: null } });
    if (address && (await live(address.patientId))) {
      const link = await tx.patientAbha.findUnique({ where: { patientId: address.patientId } });
      const differentNumber = !!numberHash && !!link?.abhaNumberHash && link.abhaNumberHash !== numberHash;
      return differentNumber ? { patientId: null, uncertain: true } : { patientId: address.patientId, uncertain: false };
    }
    const alike = await this.candidates(tx, tenantId, p);
    const missingEssentials = !p.phone || !p.yearOfBirth;
    return { patientId: null, uncertain: alike.length > 0 || missingEssentials };
  }

  private candidates(db: Prisma.TransactionClient | PrismaService, tenantId: string, p: SharedProfile) {
    const name = normalizeName(p.fullName);
    const dob = p.dateOfBirth ? new Date(`${p.dateOfBirth}T00:00:00Z`) : null;
    const phone = p.phone?.slice(-10);
    const or: Prisma.PatientWhereInput[] = [];
    if (dob) or.push({ fullNameNormalized: name, dateOfBirth: dob });
    if (phone) or.push({ fullNameNormalized: name, phone: { endsWith: phone } });
    if (phone && dob) or.push({ dateOfBirth: dob, phone: { endsWith: phone } });
    return or.length ? db.patient.findMany({ where: { tenantId, deletedAt: null, OR: or }, select, take: 5 }) : Promise.resolve([]);
  }

  private async registerFromShare(
    tx: Prisma.TransactionClient, facility: { id: string; tenantId: string }, p: SharedProfile, createdById?: string,
  ): Promise<string> {
    if (!p.phone || !p.yearOfBirth) throw new BadRequestException('The shared profile lacks a phone number or birth year; register this patient manually');
    const patient = await tx.patient.create({
      data: {
        tenantId: facility.tenantId, uhid: await mintUhid(tx, facility.tenantId),
        fullName: p.fullName, fullNameNormalized: normalizeName(p.fullName),
        dateOfBirth: new Date(`${p.dateOfBirth ?? `${p.yearOfBirth}-01-01`}T00:00:00Z`), dobEstimated: !p.dateOfBirth,
        gender: p.gender, phone: p.phone, address: p.address, registeredFacilityId: facility.id, createdById,
      },
    });
    await this.linkShared(tx, facility.tenantId, patient.id, p);
    return patient.id;
  }

  /** Records identifiers as self-shared (not verified). An existing verified link is left untouched. */
  private async linkShared(tx: Prisma.TransactionClient, tenantId: string, patientId: string, p: SharedProfile) {
    const numberHash = p.abhaNumber ? this.crypto.index(p.abhaNumber) : null;
    const current = await tx.patientAbha.findUnique({ where: { patientId } });
    if (current?.abhaNumberHash && numberHash && current.abhaNumberHash !== numberHash) {
      throw new ConflictException({ message: 'This patient is already linked to a different ABHA number', code: 'ABHA_ALREADY_LINKED' });
    }
    if (!current) {
      await tx.patientAbha.create({
        data: {
          tenantId, patientId, abhaNumberEnc: p.abhaNumber ? this.crypto.encrypt(p.abhaNumber) : null, abhaNumberHash: numberHash,
          status: 'SELF_SHARED', environment: this.settings.mode, method: 'SCAN_SHARE',
        },
      });
    }
    await this.abha.setAddress(tx, tenantId, patientId, p.abhaAddress, false, this.settings.mode);
  }

  private append(entry: ScanShareRequest, event: string, by?: string): Prisma.InputJsonValue {
    const history = (entry.history as unknown as HistoryEntry[]) ?? [];
    return [...history, { at: this.clock.now().toISOString(), event, ...(by ? { by } : {}) }] as unknown as Prisma.InputJsonValue;
  }

  // ---- reception -----------------------------------------------------------------------------

  async list(user: AuthUser, q: PageQuery & { facilityId: string; open?: boolean }) {
    const facility = await requireFacility(this.prisma, user, q.facilityId);
    const where: Prisma.ScanShareRequestWhereInput = { tenantId: facility.tenantId, facilityId: facility.id, ...(q.open ? { closedAt: null } : {}) };
    const [rows, total, failed] = await Promise.all([
      this.prisma.scanShareRequest.findMany({ where, orderBy: { createdAt: 'desc' }, ...pageArgs(q) }),
      this.prisma.scanShareRequest.count({ where }),
      this.prisma.abdmCallback.count({ where: { facilityId: facility.id, status: 'FAILED' } }),
    ]);
    const items = await Promise.all(rows.map((r) => this.present(r)));
    return { items, total, page: q.page, pageSize: q.pageSize, failedCallbacks: failed };
  }

  async get(user: AuthUser, id: string) {
    const entry = await this.find(user, id);
    const profile = this.crypto.decryptJson<SharedProfile>(entry.profileEnc);
    return {
      ...(await this.present(entry)),
      history: entry.history,
      candidates: entry.patientId ? [] : await this.candidates(this.prisma, entry.tenantId, profile),
    };
  }

  /** The single confirmation for an uncertain match: use an existing record, or register a new one. */
  async resolve(user: AuthUser, meta: RequestMeta, id: string, patientId?: string) {
    const entry = await this.find(user, id);
    if (entry.status !== 'NEEDS_REVIEW') throw new ConflictException('This request is already registered');
    if (entry.expiresAt <= this.clock.now()) throw new GoneException({ message: 'This registration request has expired; ask the patient to scan again', code: 'SHARE_EXPIRED' });
    const profile = this.crypto.decryptJson<SharedProfile>(entry.profileEnc);
    try {
      await this.prisma.$transaction(async (tx) => {
        let target = patientId;
        if (target) {
          if (!(await tx.patient.count({ where: { id: target, tenantId: entry.tenantId, deletedAt: null } }))) throw new NotFoundException('Patient not found');
          await this.linkShared(tx, entry.tenantId, target, profile);
        } else {
          target = await this.registerFromShare(tx, { id: entry.facilityId, tenantId: entry.tenantId }, profile, user.id);
        }
        const claimed = await tx.scanShareRequest.updateMany({
          where: { id, status: 'NEEDS_REVIEW' },
          data: {
            status: 'REGISTERED', patientId: target, newPatient: !patientId, reviewedById: user.id, reviewedAt: this.clock.now(),
            history: this.append(entry, patientId ? 'staff-matched-existing' : 'staff-registered-new', user.id),
          },
        });
        if (claimed.count !== 1) throw new ConflictException('Someone else handled this request');
      });
    } catch (e) {
      if (isUnique(e)) throw new ConflictException({ message: 'This ABHA number or address is already linked to another patient', code: 'ABHA_IN_USE' });
      throw e;
    }
    await this.act(user, meta, id, 'scanshare.resolve');
    return this.get(user, id);
  }

  async review(user: AuthUser, meta: RequestMeta, id: string) {
    const entry = await this.find(user, id);
    if (entry.status !== 'REGISTERED') throw new ConflictException('Match or register the patient first');
    await this.prisma.scanShareRequest.update({
      where: { id }, data: { reviewedById: user.id, reviewedAt: this.clock.now(), history: this.append(entry, 'reviewed', user.id) },
    });
    await this.act(user, meta, id, 'scanshare.review');
    return this.get(user, id);
  }

  async close(user: AuthUser, meta: RequestMeta, id: string) {
    const entry = await this.find(user, id);
    if (entry.closedAt) throw new ConflictException('This queue entry is already closed');
    await this.prisma.scanShareRequest.update({ where: { id }, data: { closedAt: this.clock.now(), history: this.append(entry, 'closed', user.id) } });
    await this.act(user, meta, id, 'scanshare.close');
    return this.get(user, id);
  }

  async retryAcknowledgement(user: AuthUser, meta: RequestMeta, id: string) {
    const entry = await this.find(user, id);
    if (entry.ackStatus === 'SENT') throw new ConflictException('The token was already sent to the patient');
    if (entry.expiresAt <= this.clock.now()) throw new GoneException({ message: 'This registration request has expired', code: 'SHARE_EXPIRED' });
    await this.acknowledge(entry);
    await this.act(user, meta, id, 'scanshare.retry-ack');
    return this.get(user, id);
  }

  private act(user: AuthUser, meta: RequestMeta, id: string, action: string) {
    return this.audit.record({ action, resourceType: 'ScanShareRequest', resourceId: id, tenantId: user.tenantId, userId: user.id }, meta);
  }

  private async find(user: AuthUser, id: string) {
    this.settings.assertEnabled();
    const entry = await this.prisma.scanShareRequest.findFirst({ where: { id, tenantId: tenantOf(user) } });
    if (!entry || !canAccessFacility(user, entry.facilityId)) throw new NotFoundException('Request not found');
    return entry;
  }

  private async present(r: ScanShareRequest) {
    const profile = this.crypto.decryptJson<SharedProfile>(r.profileEnc);
    const patient = r.patientId ? await this.prisma.patient.findFirst({ where: { id: r.patientId, tenantId: r.tenantId }, select }) : null;
    return {
      id: r.id, counterCode: r.counterCode, tokenNumber: r.tokenNumber, status: r.status, newPatient: r.newPatient,
      expired: r.expiresAt <= this.clock.now(), expiresAt: r.expiresAt, createdAt: r.createdAt, closedAt: r.closedAt,
      reviewedAt: r.reviewedAt, ackStatus: r.ackStatus, ackError: r.ackError, simulated: r.environment === 'mock',
      profile, patient,
    };
  }
}
