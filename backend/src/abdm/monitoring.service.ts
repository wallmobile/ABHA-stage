import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CLOCK, type Clock } from '../common/clock';
import type { AuthUser } from '../common/auth.types';
import type { Env } from '../config/env';
import { FhirDocumentsService } from '../fhir/fhir-documents.service';
import { PrismaService } from '../prisma/prisma.service';
import { SHAREABLE } from './hip/care-contexts.service';
import { OTP_SENDER, type OtpSender } from './hip/otp-sender';
import { AbdmSettings } from './settings';

/** Calls whose outcome arrives on a callback. The others (our answers to ABDM) are complete when ABDM accepts them. */
const WAITS_FOR_CALLBACK = ['LINK_TOKEN', 'LINK_CARE_CONTEXT', 'CONTEXT_NOTIFY', 'SMS_NOTIFY'] as const;
/** How long we wait before saying a call has no answer (the same window the linking service uses). */
export const UNANSWERED_AFTER_MS = 10 * 60_000;
/** ABDM waits for our answer to its requests; after this a request that is still unanswered is a problem. */
export const INBOUND_UNANSWERED_AFTER_MS = 2 * 60_000;
export type Severity = 'critical' | 'warning' | 'info';
export interface Attention { code: string; severity: Severity; count: number | null; message: string; hint: string }

export interface MonitoringQuery { hours: number; facilityId?: string; tenantId?: string }

const SEVERITY_ORDER: Record<Severity, number> = { critical: 0, warning: 1, info: 2 };

/**
 * What is happening on the ABDM side of this system, from our own records. It reports facts (counts, ages, reasons) and
 * says what to check; it does not claim ABDM is "up" or certified. M2 has no HIP heartbeat operation (none appears in
 * the NHA M2 material), so none is invented.
 */
@Injectable()
export class MonitoringService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: AbdmSettings,
    private readonly config: ConfigService<Env, true>,
    private readonly fhir: FhirDocumentsService,
    @Inject(OTP_SENDER) private readonly otp: OtpSender,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async snapshot(user: AuthUser, q: MonitoringQuery) {
    const now = this.clock.now();
    const since = new Date(now.getTime() - q.hours * 3600_000);
    const platform = !user.tenantId;
    const tenantId = user.tenantId ?? q.tenantId;
    const scope = { ...(tenantId ? { tenantId } : {}), ...(q.facilityId ? { facilityId: q.facilityId } : {}) };
    const unanswered = new Date(now.getTime() - UNANSWERED_AFTER_MS);
    const inboundCutoff = new Date(now.getTime() - INBOUND_UNANSWERED_AFTER_MS);

    const [facilities, hfr, logsOut, logsOutFailed, logsIn, rejected, lastOk, waiting, refusedGroups, noAnswer, inboundWaiting, inboundFailed, ccStatus, ccWithRecords, ccFailedReasons,
      transferStatus, transferFailed, consentStatus, consentsPastEnd, docs, docFailed, jobs, jobsFailed] = await Promise.all([
      this.prisma.facility.findMany({ where: { ...(tenantId ? { tenantId } : {}), ...(q.facilityId ? { id: q.facilityId } : {}), isActive: true, deletedAt: null }, select: { id: true, name: true, tenantId: true } }),
      this.prisma.abdmFacility.findMany({ where: { ...scope, isActive: true }, select: { facilityId: true, hipId: true } }),
      this.prisma.abdmLog.groupBy({ by: ['operation'], where: { ...scope, direction: 'OUT', createdAt: { gte: since } }, _count: { _all: true }, _avg: { durationMs: true }, _max: { createdAt: true } }),
      this.prisma.abdmLog.groupBy({ by: ['operation'], where: { ...scope, direction: 'OUT', createdAt: { gte: since }, OR: [{ errorCode: { not: null } }, { httpStatus: { gte: 400 } }] }, _count: { _all: true } }),
      this.prisma.abdmLog.groupBy({ by: ['operation'], where: { ...scope, direction: 'IN', createdAt: { gte: since } }, _count: { _all: true }, _max: { createdAt: true } }),
      this.prisma.abdmLog.groupBy({ by: ['errorCode'], where: { ...scope, direction: 'IN', createdAt: { gte: since }, errorCode: { not: null } }, _count: { _all: true } }),
      this.prisma.abdmLog.findFirst({ where: { ...scope, direction: 'OUT', environment: this.settings.mode, errorCode: null, httpStatus: { lt: 400 } }, orderBy: { createdAt: 'desc' }, select: { createdAt: true } }),
      this.prisma.hiecmRequest.findMany({ where: { ...scope, operation: { in: [...WAITS_FOR_CALLBACK] }, status: 'ACCEPTED', sentAt: { lt: unanswered } }, orderBy: { sentAt: 'asc' }, take: 20, select: { id: true, requestId: true, operation: true, sentAt: true, hipId: true } }),
      this.prisma.hiecmRequest.groupBy({ by: ['operation', 'errorCode', 'status'], where: { ...scope, status: { in: ['REFUSED', 'FAILED'] }, sentAt: { gte: since } }, _count: { _all: true }, _max: { sentAt: true } }),
      this.prisma.hiecmRequest.count({ where: { ...scope, status: 'NO_ANSWER', sentAt: { gte: since } } }),
      this.prisma.inboundRequest.findMany({ where: { ...scope, status: 'RECEIVED', receivedAt: { lt: inboundCutoff } }, orderBy: { receivedAt: 'asc' }, take: 20, select: { id: true, requestId: true, kind: true, receivedAt: true } }),
      this.prisma.inboundRequest.count({ where: { ...scope, status: 'ANSWER_FAILED', receivedAt: { gte: since } } }),
      this.prisma.careContext.groupBy({ by: ['linkStatus'], where: { ...scope, isActive: true }, _count: { _all: true } }),
      this.prisma.careContext.count({ where: { ...scope, isActive: true, documents: { some: SHAREABLE } } }),
      this.prisma.careContext.groupBy({ by: ['linkError'], where: { ...scope, isActive: true, linkStatus: { in: ['FAILED', 'EXPIRED'] }, linkError: { not: null } }, _count: { _all: true }, orderBy: { _count: { linkError: 'desc' } }, take: 8 }),
      this.prisma.dataTransfer.groupBy({ by: ['status'], where: { ...scope, requestedAt: { gte: since } }, _count: { _all: true } }),
      this.prisma.dataTransfer.groupBy({ by: ['reason'], where: { ...scope, status: { in: ['FAILED', 'REFUSED'] }, requestedAt: { gte: since } }, _count: { _all: true }, orderBy: { _count: { reason: 'desc' } }, take: 8 }),
      this.prisma.consent.groupBy({ by: ['status'], where: { ...scope }, _count: { _all: true } }),
      this.prisma.consent.count({ where: { ...scope, status: 'GRANTED', expiresAt: { lte: now } } }),
      this.prisma.fhirDocument.groupBy({ by: ['precheck', 'validation'], where: { ...scope, supersededAt: null }, _count: { _all: true } }),
      this.prisma.fhirDocument.findMany({ where: { ...scope, supersededAt: null, precheck: 'FAILED' }, orderBy: { createdAt: 'desc' }, take: 200, select: { profile: true, precheckIssues: true } }),
      // The queue is shared by every hospital and carries no tenant, so only the platform sees it.
      platform ? this.prisma.job.groupBy({ by: ['type', 'status'], _count: { _all: true }, _min: { runAt: true } }) : Promise.resolve([]),
      platform ? this.prisma.job.findMany({ where: { status: 'FAILED' }, orderBy: { createdAt: 'desc' }, take: 10, select: { id: true, type: true, lastError: true, attempts: true, createdAt: true } }) : Promise.resolve([]),
    ]);

    // ---- readiness -----------------------------------------------------------------------------
    const mode = this.settings.mode;
    const mapped = new Set(hfr.map((h) => h.facilityId));
    const readiness = {
      mode,
      credentialsConfigured: !!(this.config.get('ABDM_CLIENT_ID', { infer: true }) && this.config.get('ABDM_CLIENT_SECRET', { infer: true })),
      callbackConfigured: !!this.config.get('ABDM_CALLBACK_BASE_URL', { infer: true }),
      dataKeyConfigured: !!this.settings.dataKey,
      disabledReason: this.settings.disabledReason ?? null,
      jobsEnabled: this.config.get('JOBS_ENABLED', { infer: true }),
      otpSenderConfigured: this.otp.configured,
      otpSenderReason: this.otp.configured ? null : this.otp.reason ?? null,
      officialValidatorConfigured: !!this.fhir.validatorConfig,
      dataPushHosts: this.settings.dataPushHosts,
      lastSuccessfulCallAt: mode === 'mock' ? null : (lastOk?.createdAt ?? null),
      facilities: facilities.map((f) => ({ id: f.id, name: f.name, hipId: hfr.find((h) => h.facilityId === f.id)?.hipId ?? null })),
    };

    // ---- traffic -------------------------------------------------------------------------------
    const failedBy = new Map(logsOutFailed.map((r) => [r.operation, r._count._all]));
    const outbound = logsOut.map((r) => ({
      operation: r.operation, calls: r._count._all, failed: failedBy.get(r.operation) ?? 0, avgMs: Math.round(r._avg.durationMs ?? 0), lastAt: r._max.createdAt,
    })).sort((a, b) => b.calls - a.calls);
    const inbound = logsIn.map((r) => ({ operation: r.operation, requests: r._count._all, lastAt: r._max.createdAt })).sort((a, b) => b.requests - a.requests);
    const rejections = rejected.map((r) => ({ code: r.errorCode!, count: r._count._all })).sort((a, b) => b.count - a.count);
    const rejectedTotal = rejections.reduce((n, r) => n + r.count, 0);

    // ---- waiting on ABDM / ABDM waiting on us ---------------------------------------------------
    const refused = refusedGroups.map((r) => ({ operation: r.operation, code: r.errorCode, kind: r.status, count: r._count._all, lastAt: r._max.sentAt })).sort((a, b) => b.count - a.count);
    const refusedTotal = refused.reduce((n, r) => n + r.count, 0);

    // ---- linking -------------------------------------------------------------------------------
    const by = Object.fromEntries(ccStatus.map((r) => [r.linkStatus, r._count._all])) as Record<string, number>;
    const visits = ccStatus.reduce((n, r) => n + r._count._all, 0);
    const linking = {
      visits, withRecords: ccWithRecords, byStatus: by,
      notFindableElsewhere: await this.prisma.careContext.count({ where: { ...scope, isActive: true, linkStatus: { not: 'LINKED' }, documents: { some: SHAREABLE } } }),
      failureReasons: ccFailedReasons.map((r) => ({ reason: r.linkError!, count: r._count._all })),
    };

    // ---- consent and transfers ------------------------------------------------------------------
    const transfers = {
      byStatus: Object.fromEntries(transferStatus.map((r) => [r.status, r._count._all])) as Record<string, number>,
      failureReasons: transferFailed.filter((r) => r.reason).map((r) => ({ reason: r.reason!, count: r._count._all })),
    };
    const consents = { byStatus: Object.fromEntries(consentStatus.map((r) => [r.status, r._count._all])) as Record<string, number>, grantedButPastEnd: consentsPastEnd };

    // ---- documents -----------------------------------------------------------------------------
    const docTotals = { current: 0, precheckFailed: 0, validationFailed: 0, notValidated: 0 };
    for (const r of docs) {
      docTotals.current += r._count._all;
      if (r.precheck === 'FAILED') docTotals.precheckFailed += r._count._all;
      if (r.validation === 'FAILED') docTotals.validationFailed += r._count._all;
      if (r.validation === 'NOT_RUN') docTotals.notValidated += r._count._all;
    }
    const issueCounts = new Map<string, number>();
    for (const d of docFailed) {
      for (const i of (d.precheckIssues as { severity: string; message: string }[]) ?? []) {
        if (i.severity === 'error') issueCounts.set(`${d.profile}: ${i.message}`, (issueCounts.get(`${d.profile}: ${i.message}`) ?? 0) + 1);
      }
    }
    const documents = { ...docTotals, topIssues: [...issueCounts.entries()].map(([issue, count]) => ({ issue, count })).sort((a, b) => b.count - a.count).slice(0, 8) };

    // ---- queue (platform only) -----------------------------------------------------------------
    const queue = platform ? {
      byType: Object.values((jobs as { type: string; status: string; _count: { _all: number }; _min: { runAt: Date | null } }[]).reduce<Record<string, { type: string; pending: number; running: number; failed: number; oldestPendingAt: Date | null }>>((acc, r) => {
        const e = (acc[r.type] ??= { type: r.type, pending: 0, running: 0, failed: 0, oldestPendingAt: null });
        if (r.status === 'PENDING') { e.pending += r._count._all; e.oldestPendingAt = r._min.runAt && (!e.oldestPendingAt || r._min.runAt < e.oldestPendingAt) ? r._min.runAt : e.oldestPendingAt; }
        if (r.status === 'RUNNING') e.running += r._count._all;
        if (r.status === 'FAILED') e.failed += r._count._all;
        return acc;
      }, {})),
      recentFailures: jobsFailed,
    } : null;

    // ---- what needs attention ------------------------------------------------------------------
    const attention: Attention[] = [];
    const add = (a: Attention) => attention.push(a);
    if (mode === 'mock') add({ code: 'MOCK_MODE', severity: 'info', count: null, message: 'ABDM is simulated: nothing leaves this server.', hint: 'Set ABDM_MODE=sandbox with the sandbox credentials to exchange data with ABDM.' });
    if (readiness.disabledReason) add({ code: 'ABDM_DISABLED', severity: 'critical', count: null, message: `ABDM features are off: ${readiness.disabledReason}.`, hint: 'Fix the setting named and restart the API.' });
    if (mode !== 'mock' && !readiness.credentialsConfigured) add({ code: 'NO_CREDENTIALS', severity: 'critical', count: null, message: 'The ABDM client id and secret are not set.', hint: 'Set ABDM_CLIENT_ID and ABDM_CLIENT_SECRET.' });
    if (mode !== 'mock' && !readiness.callbackConfigured) add({ code: 'NO_CALLBACK_URL', severity: 'critical', count: null, message: 'No callback address is configured, so ABDM has nowhere to answer.', hint: 'Set ABDM_CALLBACK_BASE_URL and register the same address with ABDM for this HIP.' });
    if (!readiness.jobsEnabled) add({ code: 'JOBS_OFF', severity: 'critical', count: null, message: 'Background jobs are switched off on this server: linking, answers to ABDM and transfers are queued but not run.', hint: 'Set JOBS_ENABLED=true on at least one instance.' });
    const unmapped = readiness.facilities.filter((f) => !mapped.has(f.id));
    if (unmapped.length) add({ code: 'NO_HFR_ID', severity: mode === 'mock' ? 'info' : 'warning', count: unmapped.length, message: `${unmapped.length} facilit${unmapped.length > 1 ? 'ies have' : 'y has'} no HFR id: ${unmapped.slice(0, 3).map((f) => f.name).join(', ')}${unmapped.length > 3 ? '…' : ''}. Nothing is linked or shared for ${unmapped.length > 1 ? 'them' : 'it'}.`, hint: 'The platform administrator maps each facility to its Health Facility Registry id.' });
    if (mode !== 'mock' && !readiness.otpSenderConfigured) add({ code: 'NO_OTP_PROVIDER', severity: 'warning', count: null, message: 'Patients cannot link their records from their own app: this server cannot send the linking OTP.', hint: 'Integrate an SMS provider; linking started by the hospital and sharing under consent are not affected.' });
    if (waiting.length) add({ code: 'UNANSWERED_CALLS', severity: 'critical', count: waiting.length, message: `${waiting.length} call${waiting.length > 1 ? 's' : ''} to ABDM accepted more than 10 minutes ago and never answered.`, hint: 'Check that a callback URL is registered with ABDM for this HIP, and that it reaches this server.' });
    if (inboundWaiting.length) add({ code: 'ABDM_WAITING_ON_US', severity: 'critical', count: inboundWaiting.length, message: `${inboundWaiting.length} request${inboundWaiting.length > 1 ? 's' : ''} from ABDM not yet answered (more than 2 minutes).`, hint: 'Check that background jobs are running (see the queue) and the API log for the request ids.' });
    if (inboundFailed) add({ code: 'OUR_ANSWER_REFUSED', severity: 'warning', count: inboundFailed, message: `ABDM did not accept our answer to ${inboundFailed} of its request${inboundFailed > 1 ? 's' : ''}.`, hint: 'The request list in Clinical Records shows each one with ABDM\'s reason.' });
    if (refusedTotal) add({ code: 'CALLS_REFUSED', severity: 'warning', count: refusedTotal, message: `ABDM refused or reported an error for ${refusedTotal} of our call${refusedTotal > 1 ? 's' : ''}${refused[0]?.code ? ` (most often ${refused[0].code})` : ''}.`, hint: 'The table below groups them by call and code; the patient\'s record shows each one in full.' });
    if (noAnswer) add({ code: 'CALLS_NO_ANSWER', severity: 'warning', count: noAnswer, message: `${noAnswer} call${noAnswer > 1 ? 's' : ''} stopped waiting for ABDM's answer in this period.`, hint: 'Same check as unanswered calls: the callback URL registered with ABDM.' });
    if ((by.FAILED ?? 0) + (by.EXPIRED ?? 0)) add({ code: 'LINKING_FAILED', severity: 'warning', count: (by.FAILED ?? 0) + (by.EXPIRED ?? 0), message: `${(by.FAILED ?? 0) + (by.EXPIRED ?? 0)} visit${(by.FAILED ?? 0) + (by.EXPIRED ?? 0) > 1 ? 's' : ''} could not be linked with ABDM.`, hint: 'The reasons are listed below; "Link now" on the patient\'s record retries.' });
    const failedTransfers = (transfers.byStatus.FAILED ?? 0) + (transfers.byStatus.REFUSED ?? 0);
    if (failedTransfers) add({ code: 'TRANSFERS_FAILED', severity: 'warning', count: failedTransfers, message: `${failedTransfers} record transfer${failedTransfers > 1 ? 's' : ''} did not complete in this period.`, hint: 'The reasons are listed below. A consent revoked during a transfer is expected.' });
    if (docTotals.precheckFailed) add({ code: 'DOCUMENTS_FAIL_CHECK', severity: 'warning', count: docTotals.precheckFailed, message: `${docTotals.precheckFailed} health record document${docTotals.precheckFailed > 1 ? 's do' : ' does'} not meet the NRCeS profile and cannot be shared.`, hint: 'The most common gaps are listed below; usually a missing report conclusion or image.' });
    if (docTotals.validationFailed) add({ code: 'DOCUMENTS_FAIL_VALIDATION', severity: 'warning', count: docTotals.validationFailed, message: `${docTotals.validationFailed} document${docTotals.validationFailed > 1 ? 's' : ''} failed the official HL7 validator.`, hint: 'Open the document on the patient\'s record to see the validator\'s findings.' });
    if (!readiness.officialValidatorConfigured && docTotals.current) add({ code: 'VALIDATOR_NOT_RUN', severity: 'info', count: docTotals.current, message: `${docTotals.current} document${docTotals.current > 1 ? 's have' : ' has'} only had the structural check: the official HL7 validator is not configured.`, hint: 'Set FHIR_VALIDATOR_JAR, FHIR_IG_PACKAGE and JAVA_BIN.' });
    if (consents.grantedButPastEnd) add({ code: 'CONSENTS_PAST_END', severity: 'info', count: consents.grantedButPastEnd, message: `${consents.grantedButPastEnd} consent${consents.grantedButPastEnd > 1 ? 's are' : ' is'} past its end date without an expiry notice. Nothing is sent under ${consents.grantedButPastEnd > 1 ? 'them' : 'it'}.`, hint: 'No action needed; shown so an expiry notice that never came is visible.' });
    if (consents.byStatus.GRANTED) add({ code: 'SIGNATURE_UNVERIFIED', severity: 'info', count: consents.byStatus.GRANTED, message: 'Consent signatures are stored but not verified: NHA has not published how.', hint: 'Open question for NHA (plan section 4.4).' });
    if (rejectedTotal >= 5) add({ code: 'CALLBACKS_REJECTED', severity: 'warning', count: rejectedTotal, message: `${rejectedTotal} inbound request${rejectedTotal > 1 ? 's were' : ' was'} rejected by our checks in this period (${rejections.slice(0, 3).map((r) => `${r.code} ×${r.count}`).join(', ')}).`, hint: 'NO_TOKEN or BAD_TIMESTAMP from ABDM suggests a mismatch; UNKNOWN_FACILITY suggests another party using this address.' });
    if (queue && queue.byType.some((t) => t.failed)) add({ code: 'JOBS_FAILED', severity: 'warning', count: queue.byType.reduce((n, t) => n + t.failed, 0), message: 'Some background jobs failed for good.', hint: 'The failures are listed under the queue; only the error class is kept, never record content.' });
    const stuck = queue?.byType.filter((t) => t.oldestPendingAt && now.getTime() - t.oldestPendingAt.getTime() > 15 * 60_000) ?? [];
    if (stuck.length) add({ code: 'QUEUE_BACKLOG', severity: 'critical', count: stuck.reduce((n, t) => n + t.pending, 0), message: `Jobs have waited more than 15 minutes: ${stuck.map((t) => t.type).join(', ')}.`, hint: 'The worker may be stopped: check JOBS_ENABLED and the API log.' });
    attention.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);

    return {
      generatedAt: now, windowHours: q.hours, scope: platform ? (tenantId ? 'tenant' : 'platform') : 'tenant',
      attention, readiness,
      traffic: { outbound, inbound, rejections },
      waiting: { unansweredCalls: waiting, noAnswerInWindow: noAnswer, refused, inboundUnanswered: inboundWaiting, ourAnswerRefused: inboundFailed },
      linking, transfers, consents, documents, queue,
    };
  }
}
