import { Inject, Injectable, OnModuleInit, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';
import { AuditService } from '../audit/audit.service';
import { HI_TYPE_OF_PROFILE } from '../abdm/hip/care-contexts';
import { CareContextsService } from '../abdm/hip/care-contexts.service';
import { HipLinkingService } from '../abdm/hip/linking.service';
import { FieldCrypto } from '../abdm/crypto';
import { AbdmSettings } from '../abdm/settings';
import { CLOCK, type Clock } from '../common/clock';
import { isUnique } from '../common/http';
import type { Env } from '../config/env';
import { FILE_STORE, type FileStore } from '../files/file-store';
import type { CareContextKind, FhirDocument, FhirSourceType, Prisma } from '../generated/prisma/client';
import { JobsService } from '../jobs/jobs.service';
import { PrismaService } from '../prisma/prisma.service';
import { checkDocument } from './conformance';
import {
  buildDiagnosticReport, buildDischargeSummary, buildOpConsult, buildPrescription,
  type Bundle, type DocumentContext, type FileIn, type MedicationIn, type PractitionerIn,
} from './documents';
import { runOfficialValidator, type ValidatorConfig } from './validator';

export const FHIR_GENERATE = 'fhir.generate';
export const FHIR_VALIDATE = 'fhir.validate';

/** The source record is not (or no longer) final, so it has no shareable document. */
export class NotFinal extends Error {
  constructor(readonly reason: string) {
    super(reason);
    this.name = 'NotFinal';
  }
}

type Base = Omit<DocumentContext, 'generatedAt' | 'version'>;
interface Loaded {
  profile: string;
  scope: { tenantId: string; facilityId: string; patientId: string };
  /** The visit the document belongs to. */
  visit: { kind: CareContextKind; sourceId: string };
  input: Base & Record<string, unknown>;
  build: (input: never) => Bundle;
}

/** Turns the source data into a stable string for hashing: files by their digest, dates as ISO text. */
function canonical(v: unknown): unknown {
  if (Buffer.isBuffer(v)) return `sha256:${createHash('sha256').update(v).digest('hex')}`;
  if (v instanceof Date) return v.toISOString();
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, canonical(x)]));
  return v;
}

/**
 * Generates, versions and stores the NRCeS FHIR documents.
 *
 * - Generation runs from the job queue when a record becomes final (encounter completed, prescription issued,
 *   lab result approved, patient discharged) or changes afterwards (amendments). It can also be asked for directly.
 * - Unchanged source data never creates a new version. A source that stops being final (cancelled prescription,
 *   lab result under amendment) withdraws its current document.
 * - Bundles are encrypted with a key derived from ABDM_DATA_KEY and bound to their bundle id.
 * - Every document gets the structural pre-check; the official HL7 validator runs only when configured.
 */
@Injectable()
export class FhirDocumentsService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(FILE_STORE) private readonly files: FileStore,
    private readonly config: ConfigService<Env, true>,
    private readonly jobs: JobsService,
    private readonly audit: AuditService,
    private readonly fieldCrypto: FieldCrypto,
    private readonly abdm: AbdmSettings,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly careContexts: CareContextsService,
    private readonly linking: HipLinkingService,
  ) {}

  onModuleInit() {
    this.jobs.register(FHIR_GENERATE, async ({ sourceType, sourceId }) => {
      await this.generate(sourceType as FhirSourceType, sourceId);
    });
    this.jobs.register(FHIR_VALIDATE, ({ documentId }) => this.validate(documentId));
  }

  /** Queues (re)generation. Pass the transaction that finalises the record so both commit together. */
  enqueue(sourceType: FhirSourceType, sourceId: string, tx?: Prisma.TransactionClient) {
    return this.jobs.enqueue(FHIR_GENERATE, { sourceType, sourceId }, { tx });
  }

  get validatorConfig(): ValidatorConfig | null {
    const jar = this.config.get('FHIR_VALIDATOR_JAR', { infer: true });
    const ig = this.config.get('FHIR_IG_PACKAGE', { infer: true });
    return jar && ig ? { jar, ig, java: this.config.get('JAVA_BIN', { infer: true }) } : null;
  }

  async generate(sourceType: FhirSourceType, sourceId: string): Promise<{ document: FhirDocument | null; notFinal?: string }> {
    let loaded: Loaded;
    try {
      loaded = await this.load(sourceType, sourceId);
    } catch (e) {
      if (!(e instanceof NotFinal)) throw e;
      await this.withdraw(sourceType, sourceId, e.reason);
      return { document: null, notFinal: e.reason };
    }
    const inputHash = createHash('sha256').update(JSON.stringify(canonical(loaded.input))).digest('hex');
    const current = await this.prisma.fhirDocument.findFirst({ where: { sourceType, sourceId, supersededAt: null } });
    if (current?.inputHash === inputHash) return { document: current };

    const last = await this.prisma.fhirDocument.findFirst({ where: { sourceType, sourceId }, orderBy: { version: 'desc' }, select: { version: true } });
    const version = (last?.version ?? 0) + 1;
    const now = this.clock.now();
    const careContext = await this.careContexts.ensure(loaded.visit.kind, loaded.visit.sourceId);
    const bundle = loaded.build({ ...loaded.input, version, generatedAt: now } as never);
    const issues = checkDocument(bundle);
    const json = JSON.stringify(bundle);
    let doc: FhirDocument;
    try {
      doc = await this.prisma.$transaction(async (tx) => {
        if (current) {
          const gone = await tx.fhirDocument.updateMany({ where: { id: current.id, supersededAt: null }, data: { supersededAt: now } });
          if (gone.count !== 1) throw new Error('FhirDocumentChanged');
        }
        return tx.fhirDocument.create({
          data: {
            ...loaded.scope, sourceType, sourceId, profile: loaded.profile, version, bundleId: bundle.id as string,
            careContextId: careContext.id, hiType: HI_TYPE_OF_PROFILE[loaded.profile],
            contentEnc: this.encrypt(json, bundle.id as string), inputHash, sizeBytes: Buffer.byteLength(json),
            precheck: issues.some((i) => i.severity === 'error') ? 'FAILED' : 'PASSED', precheckIssues: issues as unknown as Prisma.InputJsonValue,
          },
        });
      });
    } catch (e) {
      // Another worker generated this version first; its document stands.
      if (isUnique(e) || (e as Error).message === 'FhirDocumentChanged') {
        return { document: await this.prisma.fhirDocument.findFirst({ where: { sourceType, sourceId, supersededAt: null } }) };
      }
      throw e;
    }
    await this.audit.record({
      action: 'fhir.generate', resourceType: 'FhirDocument', resourceId: doc.id, tenantId: doc.tenantId,
      metadata: { sourceType, version, precheck: doc.precheck },
    });
    if (this.validatorConfig) await this.jobs.enqueue(FHIR_VALIDATE, { documentId: doc.id });
    // A shareable record: link its visit with ABDM, or tell ABDM a linked visit has something new.
    if (doc.precheck === 'PASSED' && doc.hiType && doc.careContextId) await this.linking.recordAdded(doc.careContextId, doc.hiType);
    return { document: doc };
  }

  /** Runs the official validator on a stored document, if configured. */
  async validate(documentId: string) {
    const cfg = this.validatorConfig;
    if (!cfg) return;
    const doc = await this.prisma.fhirDocument.findUnique({ where: { id: documentId } });
    if (!doc || doc.supersededAt) return;
    const result = await runOfficialValidator(cfg, this.read(doc));
    await this.prisma.fhirDocument.update({
      where: { id: documentId },
      data: { validation: result.status, validationIssues: result.issues as unknown as Prisma.InputJsonValue, validatedAt: this.clock.now() },
    });
  }

  read(doc: Pick<FhirDocument, 'contentEnc' | 'bundleId'>): Bundle {
    return JSON.parse(this.decrypt(doc.contentEnc, doc.bundleId)) as Bundle;
  }

  // ---- storage encryption ----------------------------------------------------------------------

  private key() {
    const raw = this.config.get('ABDM_DATA_KEY', { infer: true });
    if (!raw) throw new ServiceUnavailableException('FHIR documents are not available: ABDM_DATA_KEY is not configured');
    return Buffer.from(hkdfSync('sha256', Buffer.from(raw, 'base64'), Buffer.alloc(0), 'hms:fhir:v1', 32));
  }

  private encrypt(plain: string, aad: string) {
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', this.key(), iv);
    c.setAAD(Buffer.from(aad));
    const data = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
    return ['v1', iv.toString('base64'), c.getAuthTag().toString('base64'), data.toString('base64')].join('.');
  }

  private decrypt(stored: string, aad: string) {
    const [v, iv, tag, data] = stored.split('.');
    if (v !== 'v1') throw new Error('Unknown ciphertext version');
    const d = createDecipheriv('aes-256-gcm', this.key(), Buffer.from(iv!, 'base64'));
    d.setAAD(Buffer.from(aad));
    d.setAuthTag(Buffer.from(tag!, 'base64'));
    return Buffer.concat([d.update(Buffer.from(data!, 'base64')), d.final()]).toString('utf8');
  }

  private async withdraw(sourceType: FhirSourceType, sourceId: string, reason: string) {
    const now = this.clock.now();
    const gone = await this.prisma.fhirDocument.updateMany({ where: { sourceType, sourceId, supersededAt: null }, data: { supersededAt: now, withdrawnReason: reason } });
    if (gone.count) {
      const doc = await this.prisma.fhirDocument.findFirst({ where: { sourceType, sourceId }, orderBy: { version: 'desc' }, select: { id: true, tenantId: true } });
      await this.audit.record({ action: 'fhir.withdraw', resourceType: 'FhirDocument', resourceId: doc!.id, tenantId: doc!.tenantId, metadata: { sourceType } });
    }
  }

  // ---- loading the source records --------------------------------------------------------------

  private load(sourceType: FhirSourceType, sourceId: string): Promise<Loaded> {
    switch (sourceType) {
      case 'ENCOUNTER': return this.loadEncounter(sourceId);
      case 'PRESCRIPTION': return this.loadPrescription(sourceId);
      case 'LAB_ORDER': return this.loadLabOrder(sourceId);
      case 'DISCHARGE_SUMMARY': return this.loadDischarge(sourceId);
    }
  }

  private async base(tenantId: string, facilityId: string, patientId: string): Promise<Base> {
    const [tenant, facility, hfr, patient, abha] = await Promise.all([
      this.prisma.tenant.findUniqueOrThrow({ where: { id: tenantId } }),
      this.prisma.facility.findUniqueOrThrow({ where: { id: facilityId } }),
      this.prisma.abdmFacility.findFirst({ where: { facilityId, isActive: true }, select: { hipId: true } }),
      this.prisma.patient.findUniqueOrThrow({ where: { id: patientId } }),
      this.prisma.patientAbha.findUnique({ where: { patientId } }),
    ]);
    // A link made against the simulator (or another ABDM environment) must never appear as a real ABHA number.
    let abhaNumber: string | null = null;
    if (abha?.abhaNumberEnc && abha.environment === this.abdm.mode) {
      try {
        abhaNumber = this.fieldCrypto.decrypt(abha.abhaNumberEnc);
      } catch {
        abhaNumber = null;
      }
    }
    return {
      idBase: this.config.get('FHIR_IDENTIFIER_BASE', { infer: true }) ?? `urn:hms:${tenant.code}`,
      organization: { id: facility.id, name: `${tenant.name}, ${facility.name}`, hfrId: hfr?.hipId ?? null, code: facility.code, phone: tenant.phone },
      patient: { id: patient.id, uhid: patient.uhid, fullName: patient.fullName, gender: patient.gender, dateOfBirth: patient.dateOfBirth, phone: patient.phone, abhaNumber },
    };
  }

  private async practitioner(userId: string): Promise<PractitionerIn> {
    const [user, profile] = await Promise.all([
      this.prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { id: true, fullName: true } }),
      this.prisma.practitionerProfile.findUnique({ where: { userId } }),
    ]);
    return { id: user.id, fullName: user.fullName, qualification: profile?.qualification, registrationNumber: profile?.registrationNumber, registrationCouncil: profile?.registrationCouncil, hprId: profile?.hprId };
  }

  private async patientRecord(tenantId: string, patientId: string) {
    const live = { tenantId, patientId, supersededAt: null, status: { not: 'ENTERED_IN_ERROR' as const } };
    const [allergies, history] = await Promise.all([
      this.prisma.allergy.findMany({ where: live, orderBy: { recordedAt: 'asc' } }),
      this.prisma.medicalHistoryEntry.findMany({ where: live, orderBy: { recordedAt: 'asc' } }),
    ]);
    return {
      allergies: allergies.map((a) => ({ id: a.id, substance: a.substance, code: a.code, category: a.category, reaction: a.reaction, severity: a.severity, criticality: a.criticality, status: a.status, recordedAt: a.recordedAt, note: a.note })),
      history: history.map((h) => ({ id: h.id, kind: h.kind, description: h.description, code: h.code, onset: h.onset, relationship: h.relationship, status: h.status, recordedAt: h.recordedAt })),
    };
  }

  private async fileData(list: { id: string; title: string; contentType: string; createdAt: Date; storageKey: string }[]): Promise<FileIn[]> {
    return Promise.all(list.map(async (f) => ({ id: f.id, title: f.title, contentType: f.contentType, createdAt: f.createdAt, data: await this.files.get(f.storageKey) })));
  }

  private async loadEncounter(id: string): Promise<Loaded> {
    const e = await this.prisma.encounter.findUnique({
      where: { id },
      include: {
        department: { select: { name: true } },
        diagnoses: { where: { supersededAt: null, enteredInError: false }, orderBy: { createdAt: 'asc' } },
        vitals: { where: { voidedAt: null }, orderBy: { recordedAt: 'asc' } },
        consultation: { where: { supersededAt: null }, orderBy: { createdAt: 'desc' }, take: 1 },
        labOrders: { orderBy: { createdAt: 'asc' } },
        prescriptions: { where: { status: { in: ['ACTIVE', 'PARTIALLY_DISPENSED', 'DISPENSED'] } }, include: { items: { orderBy: { position: 'asc' } } }, orderBy: { createdAt: 'asc' } },
        attachments: { where: { removedAt: null }, orderBy: { createdAt: 'asc' } },
      },
    });
    if (!e) throw new NotFinal('Encounter not found');
    if (e.status !== 'COMPLETED' || !e.completedAt) throw new NotFinal('The encounter is not completed');
    const c = e.consultation[0];
    const recorders = new Map<string, PractitionerIn>();
    for (const v of e.vitals) if (!recorders.has(v.recordedById)) recorders.set(v.recordedById, await this.practitioner(v.recordedById));
    const orderedBy = new Map<string, PractitionerIn>();
    for (const o of e.labOrders) if (!orderedBy.has(o.orderedById)) orderedBy.set(o.orderedById, await this.practitioner(o.orderedById));
    const input = {
      ...(await this.base(e.tenantId, e.facilityId, e.patientId)),
      ...(await this.patientRecord(e.tenantId, e.patientId)),
      encounter: { id: e.id, startedAt: e.startedAt, completedAt: e.completedAt, department: e.department?.name ?? null, doctor: await this.practitioner(e.doctorId) },
      complaints: ((c?.chiefComplaints as { complaint: string; duration?: string }[] | null) ?? []).map((x) => ({ complaint: x.complaint, duration: x.duration ?? null })),
      symptoms: c?.symptoms ?? null, examination: c?.examination ?? null, observations: c?.observations ?? null, treatmentPlan: c?.treatmentPlan ?? null,
      vitals: e.vitals.map((v) => ({ id: v.id, recordedAt: v.recordedAt, recordedBy: recorders.get(v.recordedById)!, systolic: v.systolic, diastolic: v.diastolic, pulse: v.pulse, respiratoryRate: v.respiratoryRate, spo2: v.spo2, temperatureC: v.temperatureC, weightKg: v.weightKg, heightCm: v.heightCm })),
      diagnoses: e.diagnoses.map((d) => ({ id: d.id, description: d.description, code: d.code, codingSystem: d.codingSystem, type: d.type, createdAt: d.createdAt })),
      investigations: e.labOrders.map((o) => ({ id: o.id, testName: o.testName, priority: o.priority, status: o.status, createdAt: o.createdAt, orderedBy: orderedBy.get(o.orderedById)! })),
      prescriptions: e.prescriptions.filter((rx) => rx.issuedAt).map((rx) => ({ id: rx.id, issuedAt: rx.issuedAt!, status: rx.status, items: rx.items.map(medicationOf) })),
      followUp: { date: e.followUpDate ? e.followUpDate.toISOString().slice(0, 10) : null, instructions: e.followUpInstructions },
      documents: await this.fileData(e.attachments),
    };
    return { profile: 'OPConsultRecord', scope: { tenantId: e.tenantId, facilityId: e.facilityId, patientId: e.patientId }, visit: { kind: 'OPD', sourceId: e.id }, input, build: buildOpConsult as Loaded['build'] };
  }

  private async loadPrescription(id: string): Promise<Loaded> {
    const rx = await this.prisma.prescription.findUnique({ where: { id }, include: { items: { orderBy: { position: 'asc' } } } });
    if (!rx) throw new NotFinal('Prescription not found');
    if (rx.status === 'DRAFT' || !rx.issuedAt) throw new NotFinal('The prescription is a draft');
    if (rx.status === 'CANCELLED') throw new NotFinal(rx.supersededAt ? 'Replaced by a revision' : 'The prescription was cancelled');
    const input = {
      ...(await this.base(rx.tenantId, rx.facilityId, rx.patientId)),
      rx: { id: rx.id, version: rx.version, status: rx.status, issuedAt: rx.issuedAt, advice: rx.advice },
      doctor: await this.practitioner(rx.doctorId),
      items: rx.items.map(medicationOf),
    };
    return { profile: 'PrescriptionRecord', scope: { tenantId: rx.tenantId, facilityId: rx.facilityId, patientId: rx.patientId }, visit: { kind: 'OPD', sourceId: rx.encounterId }, input, build: buildPrescription as Loaded['build'] };
  }

  private async loadLabOrder(id: string): Promise<Loaded> {
    const o = await this.prisma.labOrder.findUnique({
      where: { id },
      include: {
        results: { where: { supersededAt: null }, include: { components: { orderBy: { position: 'asc' } } } },
        attachments: { where: { removedAt: null }, orderBy: { createdAt: 'asc' } },
      },
    });
    if (!o) throw new NotFinal('Lab order not found');
    const r = o.results[0];
    if (o.status !== 'APPROVED' || !r?.approvedAt || !r.approvedById) throw new NotFinal('The result is not approved');
    const input = {
      ...(await this.base(o.tenantId, o.facilityId, o.patientId)),
      order: { id: o.id, testName: o.testName, testCode: o.testCode, category: o.category, createdAt: o.createdAt },
      result: {
        id: r.id, value: r.value, unit: r.unit, referenceRange: r.referenceRange, flag: r.flag, conclusion: r.conclusion, approvedAt: r.approvedAt,
        amended: !!r.supersedesId, components: r.components.map((c) => ({ id: c.id, name: c.name, code: c.code, value: c.value, unit: c.unit, referenceRange: c.referenceRange, flag: c.flag })),
      },
      interpreter: await this.practitioner(r.approvedById),
      files: await this.fileData(o.attachments),
    };
    return { profile: 'DiagnosticReportRecord', scope: { tenantId: o.tenantId, facilityId: o.facilityId, patientId: o.patientId }, visit: { kind: 'OPD', sourceId: o.encounterId }, input, build: buildDiagnosticReport as Loaded['build'] };
  }

  private async loadDischarge(admissionId: string): Promise<Loaded> {
    const a = await this.prisma.admission.findUnique({
      where: { id: admissionId },
      include: { department: { select: { name: true } }, summaries: { where: { status: 'FINAL', supersededAt: null }, take: 1 } },
    });
    if (!a) throw new NotFinal('Admission not found');
    const s = a.summaries[0];
    if (a.status !== 'DISCHARGED' || !a.dischargedAt || !s) throw new NotFinal('The patient has not been discharged');
    if (!s.finalDiagnosis || !s.hospitalCourse || !s.disposition) throw new NotFinal('The discharge summary is incomplete');
    const meds = ((s.medications as Omit<MedicationIn, 'id'>[] | null) ?? []).map((m, i) => ({ ...m, id: String(i) }));
    const input = {
      ...(await this.base(a.tenantId, a.facilityId, a.patientId)),
      ...(await this.patientRecord(a.tenantId, a.patientId)),
      admission: { id: a.id, admittedAt: a.admittedAt, dischargedAt: a.dischargedAt, reason: a.reason, department: a.department?.name ?? null, ward: a.ward, bed: a.bed },
      summary: {
        id: s.id, version: s.version, presentingComplaints: s.presentingComplaints, finalDiagnosis: s.finalDiagnosis, hospitalCourse: s.hospitalCourse,
        procedures: s.procedures, investigations: s.investigations, conditionAtDischarge: s.conditionAtDischarge, disposition: s.disposition, advice: s.advice,
        followUpDate: s.followUpDate ? s.followUpDate.toISOString().slice(0, 10) : null, followUpInstructions: s.followUpInstructions, medications: meds,
        amendmentReason: s.amendmentReason,
      },
      author: await this.practitioner(s.authorId),
    };
    return { profile: 'DischargeSummaryRecord', scope: { tenantId: a.tenantId, facilityId: a.facilityId, patientId: a.patientId }, visit: { kind: 'IPD', sourceId: a.id }, input, build: buildDischargeSummary as Loaded['build'] };
  }
}

const medicationOf = (i: { id: string; medicineName: string; dose: string; frequency: string; durationDays: number; quantity: number; route: string | null; timing: string | null; instructions: string | null }): MedicationIn => ({
  id: i.id, medicineName: i.medicineName, dose: i.dose, frequency: i.frequency, durationDays: i.durationDays, quantity: i.quantity, route: i.route, timing: i.timing, instructions: i.instructions,
});
