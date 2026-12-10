import { createHash } from 'node:crypto';
import {
  ABDM_SYSTEMS, CLINICAL_DIAGNOSIS, DISCHARGE_DISPOSITION, DOC, DS_SECTIONS, ENCOUNTER_CLASS, ICD10, ICD10_CODE, ID_TYPE, INTERPRETATION,
  LAB_REPORT_DOC, LOINC, LOINC_CODE, OP_SECTIONS, ROUTE_CODES, SCT, UCUM, VITAL_SIGNS_CATEGORY, VITALS, profile, type Coding,
} from './codes';

/**
 * NRCeS FHIR R4 document bundles (OPConsultRecord, PrescriptionRecord, DiagnosticReportRecord, DischargeSummaryRecord)
 * built from finalised records. Pure functions: the caller loads the data; nothing here touches the database.
 *
 * Coding policy: a code is sent only when we hold a real one (ICD-10 or SNOMED codes entered by staff, LOINC codes on
 * lab parameters, and the fixed codes in ./codes). Everything else is text, which the profiles allow. Where a code
 * comes from staff, its display is the text they entered, not the terminology's own display (we have no terminology
 * server), and the official validator may warn about that.
 */

export type Resource = Record<string, unknown> & { resourceType: string; id: string };
export interface Bundle extends Record<string, unknown> { resourceType: 'Bundle'; entry: { fullUrl: string; resource: Resource }[] }

// ---- inputs ------------------------------------------------------------------------------------

export interface PractitionerIn {
  id: string; fullName: string; qualification?: string | null; registrationNumber?: string | null; registrationCouncil?: string | null; hprId?: string | null;
}
export interface DocumentContext {
  /** Identifier namespace of this hospital, e.g. urn:hms:demo-hospital. */
  idBase: string;
  generatedAt: Date;
  version: number;
  organization: { id: string; name: string; hfrId: string | null; code: string; phone?: string | null };
  patient: { id: string; uhid: string; fullName: string; gender: string; dateOfBirth: Date; phone: string; abhaNumber?: string | null };
}
export interface AllergyIn {
  id: string; substance: string; code: string | null; category: string; reaction: string | null; severity: string | null; criticality: string;
  status: string; recordedAt: Date; note?: string | null;
}
export interface HistoryIn {
  id: string; kind: string; description: string; code: string | null; onset: string | null; relationship: string | null; status: string; recordedAt: Date;
}
export interface DiagnosisIn { id: string; description: string; code: string | null; codingSystem: string | null; type: string; createdAt: Date }
export interface VitalIn {
  id: string; recordedAt: Date; systolic?: number | null; diastolic?: number | null; pulse?: number | null; respiratoryRate?: number | null;
  spo2?: number | null; temperatureC?: number | null; weightKg?: number | null; heightCm?: number | null;
  /** Whoever took the reading (a nurse or the doctor): the performer of its observations. */
  recordedBy: PractitionerIn;
}
export interface MedicationIn {
  id: string; medicineName: string; dose: string; frequency: string; durationDays?: number | null; quantity?: number | null;
  route?: string | null; timing?: string | null; instructions?: string | null;
}
export interface FileIn { id: string; title: string; contentType: string; createdAt: Date; data: Buffer }
export interface ComponentIn { id: string; name: string; code: string | null; value: string; unit: string | null; referenceRange: string | null; flag: string | null }

export interface OpConsultIn extends DocumentContext {
  encounter: { id: string; startedAt: Date; completedAt: Date; department: string | null; doctor: PractitionerIn };
  complaints: { complaint: string; duration?: string | null }[];
  symptoms: string | null; examination: string | null; observations: string | null; treatmentPlan: string | null;
  vitals: VitalIn[]; diagnoses: DiagnosisIn[]; allergies: AllergyIn[]; history: HistoryIn[];
  investigations: { id: string; testName: string; priority: string; status: string; createdAt: Date; orderedBy: PractitionerIn }[];
  prescriptions: { id: string; issuedAt: Date; status: string; items: MedicationIn[] }[];
  followUp: { date: string | null; instructions: string | null };
  documents: FileIn[];
}
export interface PrescriptionIn extends DocumentContext {
  rx: { id: string; version: number; status: string; issuedAt: Date; advice: string | null };
  doctor: PractitionerIn;
  items: MedicationIn[];
}
export interface DiagnosticReportIn extends DocumentContext {
  order: { id: string; testName: string; testCode: string | null; category: string; createdAt: Date };
  result: {
    id: string; value: string; unit: string | null; referenceRange: string | null; flag: string | null; conclusion: string | null;
    approvedAt: Date; amended: boolean; components: ComponentIn[];
  };
  interpreter: PractitionerIn;
  files: FileIn[];
}
export interface DischargeSummaryIn extends DocumentContext {
  admission: { id: string; admittedAt: Date; dischargedAt: Date; reason: string; department: string | null; ward: string | null; bed: string | null };
  summary: {
    id: string; version: number; presentingComplaints: string | null; finalDiagnosis: string; hospitalCourse: string; procedures: string | null;
    investigations: string | null; conditionAtDischarge: string | null; disposition: string; advice: string | null;
    followUpDate: string | null; followUpInstructions: string | null; medications: MedicationIn[]; amendmentReason: string | null;
  };
  author: PractitionerIn;
  allergies: AllergyIn[]; history: HistoryIn[];
}

// ---- helpers -----------------------------------------------------------------------------------

/** Stable UUID from parts, so the same record maps to the same resource id in every version of a document. */
export function uuidFrom(...parts: string[]): string {
  const h = createHash('sha256').update(parts.join('|')).digest('hex');
  const v = `5${h.slice(13, 16)}`;
  const variant = ((parseInt(h[16]!, 16) & 0x3) | 0x8).toString(16) + h.slice(17, 20);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${v}-${variant}-${h.slice(20, 32)}`;
}
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/** Generated XHTML narrative; each line of text becomes a paragraph. */
export const narrative = (text: string) => ({
  status: 'generated',
  div: `<div xmlns="http://www.w3.org/1999/xhtml" lang="en-IN" xml:lang="en-IN">${text.split(/\r?\n/).filter((l) => l.trim()).map((l) => `<p>${esc(l)}</p>`).join('')}</div>`,
});

// ---- narrative -----------------------------------------------------------------------------------
// FHIR asks every resource to carry a human-readable text (dom-6), so that a reader without the structured
// data still sees what the resource says. It is built from the resource's own fields, never from anything else.
const shown = (v: unknown): string | null => {
  if (v == null || v === '') return null;
  if (typeof v === 'string' || typeof v === 'number') return String(v);
  if (Array.isArray(v)) return v.map(shown).filter(Boolean).join('; ') || null;
  const o = v as Record<string, unknown>;
  if (typeof o.text === 'string' && o.text) return o.text;
  const coding = (o.coding as { display?: string; code?: string }[] | undefined)?.[0];
  if (coding) return coding.display ?? coding.code ?? null;
  if (o.family || o.given) return [...((o.given as string[]) ?? []), o.family].filter(Boolean).join(' ');
  if (o.value != null && (o.unit || o.code)) return `${o.value} ${o.unit ?? o.code}`;
  if (o.value != null && typeof o.value !== 'object') return String(o.value);
  if (o.start || o.end) return [o.start, o.end].filter(Boolean).join(' to ');
  if (typeof o.display === 'string') return o.display;
  return null;
};
const NARRATIVE_FIELDS: [string, string][] = [
  ['name', 'Name'], ['title', 'Title'], ['code', 'What'], ['medicationCodeableConcept', 'Medicine'], ['type', 'Type'], ['class', 'Class'],
  ['gender', 'Gender'], ['birthDate', 'Born'], ['qualification', 'Qualification'], ['description', 'Description'],
  ['clinicalStatus', 'Status'], ['severity', 'Severity'], ['criticality', 'Criticality'], ['reaction', 'Reaction'],
  ['valueQuantity', 'Value'], ['valueString', 'Value'], ['interpretation', 'Interpretation'], ['conclusion', 'Conclusion'],
  ['dosageInstruction', 'Directions'], ['reasonCode', 'Reason'], ['status', 'Status'],
  ['effectiveDateTime', 'When'], ['authoredOn', 'When'], ['recordedDate', 'Recorded'], ['onsetDateTime', 'Since'], ['onsetString', 'Since'],
  ['period', 'Period'], ['start', 'Starts'], ['date', 'Date'],
];
/** A short generated narrative for a resource that has none. Safe to call twice: an existing narrative is kept. */
export function withNarrative<T extends Resource>(r: T): T {
  if (r.text) return r;
  const lines = [r.resourceType.replace(/([a-z])([A-Z])/g, '$1 $2')];
  const seen = new Set<string>();
  for (const [field, label] of NARRATIVE_FIELDS) {
    const value = r[field] === undefined ? null : field === 'dosageInstruction' ? shown((r[field] as { text?: string }[]).map((d) => d.text)) : shown(r[field]);
    if (value && !seen.has(`${label}:${value}`)) {
      seen.add(`${label}:${value}`);
      lines.push(`${label}: ${value}`);
    }
  }
  const components = (r.component as { code?: unknown; valueQuantity?: unknown }[] | undefined)?.map((c) => `${shown(c.code) ?? ''} ${shown(c.valueQuantity) ?? ''}`.trim()).filter(Boolean);
  if (components?.length) lines.push(`Components: ${components.join('; ')}`);
  return { ...r, text: narrative(lines.join('\n')) };
}
const sys = (base: string, name: string) => (base.startsWith('urn:') ? `${base}:${name}` : `${base.replace(/\/$/, '')}/${name}`);
const text = (t: string) => ({ text: t });
// Copies the coding: the constants in ./codes are shared and a bundle must never alias them.
const coded = (coding: Coding, t?: string) => ({ coding: [{ ...coding }], text: t ?? coding.display });
const date = (d: Date) => d.toISOString().slice(0, 10);
const instant = (d: Date) => d.toISOString();
const GENDER: Record<string, string> = { MALE: 'male', FEMALE: 'female', OTHER: 'other', UNDISCLOSED: 'unknown' };
const ROUTE_TEXT: Record<string, string> = {
  ORAL: 'By mouth', SUBLINGUAL: 'Under the tongue', TOPICAL: 'On the skin', INHALATION: 'Inhaled', NASAL: 'In the nose', OPHTHALMIC: 'In the eye',
  OTIC: 'In the ear', RECTAL: 'Rectal', VAGINAL: 'Vaginal', TRANSDERMAL: 'Skin patch', INTRAVENOUS: 'Intravenous', INTRAMUSCULAR: 'Intramuscular',
  SUBCUTANEOUS: 'Subcutaneous', OTHER: 'Other',
};
const TIMING_TEXT: Record<string, string> = {
  BEFORE_FOOD: 'Before food', AFTER_FOOD: 'After food', WITH_FOOD: 'With food', EMPTY_STOMACH: 'On an empty stomach', BEDTIME: 'At bedtime', AS_NEEDED: 'When needed',
};

/** Collects resources for one document; each resource is added once and referenced by its urn:uuid. */
class DocumentWriter {
  readonly entries: { fullUrl: string; resource: Resource }[] = [];
  private readonly seen = new Set<string>();

  constructor(readonly ctx: DocumentContext, readonly key: string) {}

  add(r: Resource) {
    const url = `urn:uuid:${r.id}`;
    if (!this.seen.has(url)) {
      this.seen.add(url);
      this.entries.push({ fullUrl: url, resource: r });
    }
    return { reference: url };
  }

  ref(r: Resource, type?: boolean) {
    return { ...this.add(r), ...(type ? { type: r.resourceType } : {}) };
  }

  patient() {
    const p = this.ctx.patient;
    return this.ref({
      resourceType: 'Patient', id: p.id, meta: { profile: [profile('Patient')] },
      identifier: [
        { type: coded(ID_TYPE.medicalRecord), system: sys(this.ctx.idBase, 'uhid'), value: p.uhid },
        ...(p.abhaNumber ? [{ type: coded(ID_TYPE.abha), system: ABDM_SYSTEMS.abha, value: p.abhaNumber }] : []),
      ],
      name: [{ text: p.fullName }],
      telecom: [{ system: 'phone', value: p.phone, use: 'mobile' }],
      gender: GENDER[p.gender] ?? 'unknown',
      birthDate: date(p.dateOfBirth),
    });
  }

  organization() {
    const o = this.ctx.organization;
    return this.ref({
      resourceType: 'Organization', id: o.id, meta: { profile: [profile('Organization')] },
      identifier: [
        o.hfrId
          ? { type: coded(ID_TYPE.provider), system: ABDM_SYSTEMS.hfr, value: o.hfrId }
          : { type: coded(ID_TYPE.provider), system: sys(this.ctx.idBase, 'facility'), value: o.code },
      ],
      name: o.name,
      ...(o.phone ? { telecom: [{ system: 'phone', value: o.phone, use: 'work' }] } : {}),
    });
  }

  practitioner(p: PractitionerIn) {
    const identifier = p.hprId
      ? { type: coded(ID_TYPE.medicalLicense), system: ABDM_SYSTEMS.hpr, value: p.hprId }
      : p.registrationNumber
        ? { type: coded(ID_TYPE.medicalLicense), system: sys(this.ctx.idBase, `registration:${(p.registrationCouncil ?? 'council').toLowerCase().replace(/[^a-z0-9]+/g, '-')}`), value: p.registrationNumber }
        : { type: coded(ID_TYPE.provider), system: sys(this.ctx.idBase, 'staff'), value: p.id };
    return this.ref({
      resourceType: 'Practitioner', id: p.id, meta: { profile: [profile('Practitioner')] },
      identifier: [identifier],
      name: [{ text: p.fullName }],
      ...(p.qualification ? { qualification: [{ code: text(p.qualification) }] } : {}),
    });
  }

  allergy(a: AllergyIn) {
    return this.ref({
      resourceType: 'AllergyIntolerance', id: a.id, meta: { profile: [profile('AllergyIntolerance')] },
      clinicalStatus: coded({ system: 'http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical', code: a.status === 'RESOLVED' ? 'resolved' : 'active', display: a.status === 'RESOLVED' ? 'Resolved' : 'Active' }),
      verificationStatus: coded({ system: 'http://terminology.hl7.org/CodeSystem/allergyintolerance-verification', code: 'confirmed', display: 'Confirmed' }),
      category: [a.category.toLowerCase()],
      criticality: a.criticality === 'UNABLE_TO_ASSESS' ? 'unable-to-assess' : a.criticality.toLowerCase(),
      code: a.code ? { coding: [{ system: SCT, code: a.code, display: a.substance }], text: a.substance } : text(a.substance),
      patient: this.patient(),
      recordedDate: instant(a.recordedAt),
      ...(a.reaction ? { reaction: [{ manifestation: [text(a.reaction)], ...(a.severity ? { severity: a.severity.toLowerCase() } : {}) }] } : {}),
      ...(a.note ? { note: [{ text: a.note }] } : {}),
    });
  }

  /** Conditions, surgeries and family history from the patient's history. Entered-in-error entries are left out by the caller. */
  history(h: HistoryIn) {
    const status = h.status === 'RESOLVED' ? { code: 'resolved', display: 'Resolved' } : { code: 'active', display: 'Active' };
    if (h.kind === 'SURGERY') {
      return this.ref({
        resourceType: 'Procedure', id: h.id, meta: { profile: [profile('Procedure')] },
        status: 'completed', code: h.code ? { coding: [{ system: SCT, code: h.code, display: h.description }], text: h.description } : text(h.description),
        subject: this.patient(), ...(h.onset ? { performedString: h.onset } : {}),
      });
    }
    if (h.kind === 'FAMILY') {
      return this.ref({
        resourceType: 'FamilyMemberHistory', id: h.id, meta: { profile: [profile('FamilyMemberHistory')] },
        status: 'completed', patient: this.patient(), relationship: text(h.relationship ?? 'Relative'),
        condition: [{ code: h.code ? { coding: [{ system: SCT, code: h.code, display: h.description }], text: h.description } : text(h.description), ...(h.onset ? { onsetString: h.onset } : {}) }],
      });
    }
    if (h.kind === 'MEDICATION') {
      return this.ref({
        resourceType: 'MedicationStatement', id: h.id, meta: { profile: [profile('MedicationStatement')] },
        status: h.status === 'RESOLVED' ? 'completed' : 'active', medicationCodeableConcept: text(h.description), subject: this.patient(),
        dateAsserted: instant(h.recordedAt),
      });
    }
    return this.ref({
      resourceType: 'Condition', id: h.id, meta: { profile: [profile('Condition')] },
      clinicalStatus: coded({ system: 'http://terminology.hl7.org/CodeSystem/condition-clinical', ...status }),
      code: h.code ? { coding: [{ system: SCT, code: h.code, display: h.description }], text: h.description } : text(h.description),
      subject: this.patient(), ...(h.onset ? { onsetString: h.onset } : {}), recordedDate: instant(h.recordedAt),
    });
  }

  diagnosis(d: DiagnosisIn, encounter?: { reference: string }) {
    const coding = d.code
      ? d.codingSystem === 'SNOMED_CT' ? [{ system: SCT, code: d.code, display: d.description }]
        : d.codingSystem === 'ICD10' || (!d.codingSystem && ICD10_CODE.test(d.code)) ? [{ system: ICD10, code: d.code, display: d.description }]
          : []
      : [];
    return this.ref({
      resourceType: 'Condition', id: d.id, meta: { profile: [profile('Condition')] },
      clinicalStatus: coded({ system: 'http://terminology.hl7.org/CodeSystem/condition-clinical', code: 'active', display: 'Active' }),
      code: { ...(coding.length ? { coding } : {}), text: d.description },
      subject: this.patient(), ...(encounter ? { encounter } : {}), recordedDate: instant(d.createdAt),
    });
  }

  medication(m: MedicationIn, owner: string, when: Date, requester: PractitionerIn, status: string, encounter?: { reference: string }) {
    const route = m.route ? (ROUTE_CODES[m.route] ? coded(ROUTE_CODES[m.route]!, ROUTE_TEXT[m.route]) : text(ROUTE_TEXT[m.route] ?? m.route)) : undefined;
    const parts = [m.dose, m.frequency, m.durationDays ? `for ${m.durationDays} days` : null, m.route ? ROUTE_TEXT[m.route]?.toLowerCase() : null,
      m.timing ? TIMING_TEXT[m.timing]?.toLowerCase() : null].filter(Boolean);
    return this.ref({
      resourceType: 'MedicationRequest', id: uuidFrom(owner, 'medication', m.id), meta: { profile: [profile('MedicationRequest')] },
      status, intent: 'order', medicationCodeableConcept: text(m.medicineName), subject: this.patient(), ...(encounter ? { encounter } : {}),
      authoredOn: instant(when), requester: this.practitioner(requester),
      dosageInstruction: [{
        text: parts.join(', '),
        ...(m.timing ? { additionalInstruction: [text(TIMING_TEXT[m.timing] ?? m.timing)] } : {}),
        ...(m.instructions ? { patientInstruction: m.instructions } : {}),
        ...(m.timing === 'AS_NEEDED' ? { asNeededBoolean: true } : {}),
        ...(route ? { route } : {}),
      }],
      ...(m.quantity || m.durationDays ? {
        dispenseRequest: {
          ...(m.quantity ? { quantity: { value: m.quantity } } : {}),
          ...(m.durationDays ? { expectedSupplyDuration: { value: m.durationDays, unit: 'days', system: UCUM, code: 'd' } } : {}),
        },
      } : {}),
    }, true);
  }

  binaryFile(f: FileIn, owner: string) {
    return this.ref({
      resourceType: 'DocumentReference', id: uuidFrom(owner, 'file', f.id), meta: { profile: [profile('DocumentReference')] },
      status: 'current', docStatus: 'final', type: text(f.title), subject: this.patient(), date: instant(f.createdAt),
      content: [{ attachment: { contentType: f.contentType, data: f.data.toString('base64'), title: f.title, creation: instant(f.createdAt) } }],
    }, true);
  }

  composition(fields: Record<string, unknown>) {
    return {
      resourceType: 'Composition', id: uuidFrom(this.key, 'composition', String(this.ctx.version)),
      meta: { versionId: String(this.ctx.version), lastUpdated: instant(this.ctx.generatedAt), profile: [profile(fields.profile as string)] },
      language: 'en-IN',
      identifier: { system: sys(this.ctx.idBase, 'composition'), value: uuidFrom(this.key, 'composition', String(this.ctx.version)) },
      status: 'final',
      date: instant(this.ctx.generatedAt),
      custodian: this.organization(),
      ...Object.fromEntries(Object.entries(fields).filter(([k]) => k !== 'profile')),
    } as Resource;
  }

  bundle(composition: Resource): Bundle {
    const all = [{ fullUrl: `urn:uuid:${composition.id}`, resource: composition }, ...this.entries].map((e) => ({ ...e, resource: withNarrative(e.resource) }));
    const id = uuidFrom(this.key, 'bundle', String(this.ctx.version));
    return {
      resourceType: 'Bundle', id,
      meta: { versionId: String(this.ctx.version), lastUpdated: instant(this.ctx.generatedAt), profile: [profile('DocumentBundle')],
        security: [{ system: 'http://terminology.hl7.org/CodeSystem/v3-Confidentiality', code: 'V', display: 'very restricted' }] },
      identifier: { system: sys(this.ctx.idBase, 'document'), value: id },
      type: 'document',
      timestamp: instant(this.ctx.generatedAt),
      entry: all,
    };
  }
}

const section = (title: string, code: Coding | null, entries: { reference: string; type?: string }[], body?: string | null) => ({
  title,
  ...(code ? { code: coded(code) } : { code: text(title) }),
  ...(body?.trim() ? { text: narrative(body) } : {}),
  ...(entries.length ? { entry: entries } : {}),
});
/** A section needs entries or narrative text (cmp-1); empty ones are dropped. */
const nonEmpty = <T extends { entry?: unknown[]; text?: unknown }>(s: T[]) => s.filter((x) => x.entry?.length || x.text);

function vitalObservations(w: DocumentWriter, v: VitalIn, encounter: { reference: string }) {
  const base = (key: string, code: Coding) => ({
    resourceType: 'Observation', id: uuidFrom(v.id, key), meta: { profile: [profile('ObservationVitalSigns')] }, status: 'final',
    category: [coded(VITAL_SIGNS_CATEGORY)], code: coded(code), subject: w.patient(), encounter, effectiveDateTime: instant(v.recordedAt), performer: [w.practitioner(v.recordedBy)],
  });
  const qty = (value: number, unit: string, code: string) => ({ value, unit, system: UCUM, code });
  const out: { reference: string }[] = [];
  if (v.systolic != null || v.diastolic != null) {
    out.push(w.add({
      ...base('bp', VITALS.bloodPressure),
      component: [
        ...(v.systolic != null ? [{ code: coded(VITALS.systolic), valueQuantity: qty(v.systolic, 'mmHg', 'mm[Hg]') }] : []),
        ...(v.diastolic != null ? [{ code: coded(VITALS.diastolic), valueQuantity: qty(v.diastolic, 'mmHg', 'mm[Hg]') }] : []),
      ],
    }));
  }
  const simple: [keyof VitalIn, Coding, string, string, string][] = [
    ['pulse', VITALS.heartRate, 'beats/minute', '/min', 'hr'],
    ['respiratoryRate', VITALS.respiratoryRate, 'breaths/minute', '/min', 'rr'],
    ['spo2', VITALS.oxygenSaturation, '%', '%', 'spo2'],
    ['temperatureC', VITALS.temperature, 'Cel', 'Cel', 'temp'],
    ['weightKg', VITALS.weight, 'kg', 'kg', 'wt'],
    ['heightCm', VITALS.height, 'cm', 'cm', 'ht'],
  ];
  for (const [field, code, unit, ucum, key] of simple) {
    const value = v[field] as number | null | undefined;
    if (value != null) {
      const isBody = field === 'weightKg' || field === 'heightCm';
      out.push(w.add({ ...base(key, code), ...(isBody ? { meta: { profile: [profile('ObservationBodyMeasurement')] } } : {}), valueQuantity: qty(value, unit, ucum) }));
    }
  }
  if (v.weightKg && v.heightCm) {
    const bmi = Math.round((v.weightKg / (v.heightCm / 100) ** 2) * 10) / 10;
    out.push(w.add({ ...base('bmi', VITALS.bmi), meta: { profile: [profile('ObservationBodyMeasurement')] }, valueQuantity: qty(bmi, 'kg/m2', 'kg/m2') }));
  }
  return out;
}

const textObservation = (w: DocumentWriter, owner: string, key: string, label: string, value: string, when: Date, performer: { reference: string }, encounter?: { reference: string }) =>
  w.add({
    resourceType: 'Observation', id: uuidFrom(owner, key), meta: { profile: [profile('Observation')] }, status: 'final',
    code: text(label), subject: w.patient(), ...(encounter ? { encounter } : {}), effectiveDateTime: instant(when), performer: [performer], valueString: value,
  });

/** Past medication is left out where the profile has no section for it (the discharge summary): an entry no section points to is invalid. */
const historyEntries = (w: DocumentWriter, history: HistoryIn[], withMedication = true) => ({
  medical: history.filter((h) => h.kind === 'CONDITION' || h.kind === 'SURGERY').map((h) => w.history(h)),
  family: history.filter((h) => h.kind === 'FAMILY').map((h) => w.history(h)),
  medication: withMedication ? history.filter((h) => h.kind === 'MEDICATION').map((h) => w.history(h)) : [],
});

// ---- documents ---------------------------------------------------------------------------------

/** OPConsultRecord for a completed outpatient encounter. */
export function buildOpConsult(d: OpConsultIn): Bundle {
  const w = new DocumentWriter(d, `encounter:${d.encounter.id}`);
  const e = d.encounter;
  const patient = w.patient();
  const doctor = w.practitioner(e.doctor);
  const encounterId = e.id;
  const encRef = { reference: `urn:uuid:${encounterId}` };
  const diagnoses = d.diagnoses.map((x) => w.diagnosis(x, encRef));
  w.add({
    resourceType: 'Encounter', id: encounterId, meta: { profile: [profile('Encounter')] },
    identifier: [{ system: sys(d.idBase, 'encounter'), value: encounterId }],
    status: 'finished', class: { ...ENCOUNTER_CLASS.ambulatory },
    ...(e.department ? { serviceType: text(e.department) } : {}),
    subject: patient, participant: [{ individual: doctor }],
    period: { start: instant(e.startedAt), end: instant(e.completedAt) },
    ...(diagnoses.length ? {
      diagnosis: d.diagnoses.map((x, i) => ({ condition: diagnoses[i], use: coded(CLINICAL_DIAGNOSIS), rank: x.type === 'PRIMARY' ? 1 : 2 })),
    } : {}),
    serviceProvider: w.organization(),
  });

  const complaints = d.complaints.map((c, i) => w.add({
    resourceType: 'Condition', id: uuidFrom(encounterId, 'complaint', String(i)), meta: { profile: [profile('Condition')] },
    clinicalStatus: coded({ system: 'http://terminology.hl7.org/CodeSystem/condition-clinical', code: 'active', display: 'Active' }),
    code: text(c.complaint), subject: patient, encounter: encRef, ...(c.duration ? { onsetString: c.duration } : {}),
  }));
  const exam = [
    ...d.vitals.flatMap((v) => vitalObservations(w, v, encRef)),
    ...(d.examination ? [textObservation(w, encounterId, 'examination', 'Physical examination', d.examination, e.completedAt, doctor, encRef)] : []),
  ];
  const other = [
    ...(d.symptoms ? [textObservation(w, encounterId, 'symptoms', 'Symptoms', d.symptoms, e.completedAt, doctor, encRef)] : []),
    ...(d.observations ? [textObservation(w, encounterId, 'observations', 'Clinical observations', d.observations, e.completedAt, doctor, encRef)] : []),
  ];
  const hist = historyEntries(w, d.history);
  const orders = d.investigations.map((o) => w.add({
    resourceType: 'ServiceRequest', id: o.id, meta: { profile: [profile('ServiceRequest')] },
    status: o.status === 'CANCELLED' ? 'revoked' : o.status === 'APPROVED' ? 'completed' : 'active', intent: 'order',
    priority: o.priority === 'STAT' ? 'stat' : o.priority === 'URGENT' ? 'urgent' : 'routine',
    code: text(o.testName), subject: patient, encounter: encRef, authoredOn: instant(o.createdAt), requester: w.practitioner(o.orderedBy),
  }));
  const meds = [
    ...d.prescriptions.flatMap((rx) => rx.items.map((m) => w.medication(m, rx.id, rx.issuedAt, e.doctor, 'active', encRef))),
    ...hist.medication,
  ];
  const followUp = d.followUp.date
    ? [w.add({
        resourceType: 'Appointment', id: uuidFrom(encounterId, 'follow-up'), meta: { profile: [profile('Appointment')] },
        // The doctor gives a review date, not a time slot: this is a proposed visit (any time that day), not a booking.
        // The NRCeS profile needs a start and FHIR (app-2) wants an end whenever there is a start.
        status: 'proposed', description: d.followUp.instructions ?? 'Follow-up visit', start: `${d.followUp.date}T00:00:00+05:30`, end: `${d.followUp.date}T23:59:59+05:30`,
        participant: [{ actor: patient, status: 'needs-action' }, { actor: doctor, status: 'needs-action' }],
      })]
    : [];
  const docs = d.documents.map((f) => w.binaryFile(f, encounterId));

  const sections = nonEmpty([
    section('Chief complaints', OP_SECTIONS.chiefComplaints, complaints),
    section('Physical examination', OP_SECTIONS.physicalExamination, exam),
    section('Allergies', OP_SECTIONS.allergies, d.allergies.map((a) => w.allergy(a))),
    section('Medical history', OP_SECTIONS.medicalHistory, hist.medical),
    section('Family history', OP_SECTIONS.familyHistory, hist.family),
    section('Investigation advice', OP_SECTIONS.investigationAdvice, orders),
    section('Medications', OP_SECTIONS.medications, meds),
    section('Follow-up', OP_SECTIONS.followUp, followUp, d.followUp.date ? null : d.followUp.instructions),
    section('Other observations', OP_SECTIONS.otherObservations, other),
    section('Documents', OP_SECTIONS.documentReference, docs),
    // Not defined by the profile; allowed after the defined sections.
    section('Diagnosis', null, diagnoses),
    section('Treatment plan', null, [], d.treatmentPlan),
  ]);
  return w.bundle(w.composition({
    profile: 'OPConsultRecord', type: coded(DOC.opConsult), subject: patient, encounter: encRef, author: [doctor],
    title: 'Consultation Report', section: sections,
  }));
}

/** PrescriptionRecord for one issued prescription. */
export function buildPrescription(d: PrescriptionIn): Bundle {
  const w = new DocumentWriter(d, `prescription:${d.rx.id}`);
  const patient = w.patient();
  const doctor = w.practitioner(d.doctor);
  const status = d.rx.status === 'CANCELLED' ? 'cancelled' : d.rx.status === 'DISPENSED' ? 'completed' : 'active';
  const meds = d.items.map((m) => w.medication(m, d.rx.id, d.rx.issuedAt, d.doctor, status));
  return w.bundle(w.composition({
    profile: 'PrescriptionRecord', type: coded(DOC.prescription), subject: patient, author: [doctor],
    title: 'Prescription record', section: [section('Prescription record', DOC.prescription, meds, d.rx.advice ? `Advice: ${d.rx.advice}` : null)],
  }));
}

/** DiagnosticReportRecord for one approved lab or imaging order. */
export function buildDiagnosticReport(d: DiagnosticReportIn): Bundle {
  const w = new DocumentWriter(d, `lab-order:${d.order.id}`);
  const patient = w.patient();
  const interpreter = w.practitioner(d.interpreter);
  const r = d.result;
  const when = instant(r.approvedAt);
  const value = (v: string, unit: string | null) =>
    /^-?\d+(\.\d+)?$/.test(v.trim()) ? { valueQuantity: { value: Number(v), ...(unit ? { unit } : {}) } } : { valueString: unit ? `${v} ${unit}` : v };
  const observation = (key: string, name: string, code: string | null, v: string, unit: string | null, range: string | null, flag: string | null) =>
    w.add({
      resourceType: 'Observation', id: uuidFrom(r.id, key), meta: { profile: [profile('Observation')] }, status: r.amended ? 'amended' : 'final',
      code: code && LOINC_CODE.test(code) ? { coding: [{ system: LOINC, code, display: name }], text: name } : text(name),
      subject: patient, effectiveDateTime: when, issued: when, performer: [interpreter], ...value(v, unit),
      ...(flag && INTERPRETATION[flag] ? { interpretation: [coded(INTERPRETATION[flag])] } : {}),
      ...(range ? { referenceRange: [{ text: range }] } : {}),
    });
  const results = r.components.length
    ? r.components.map((c) => observation(c.id, c.name, c.code, c.value, c.unit, c.referenceRange, c.flag))
    : r.value && r.value !== r.conclusion ? [observation('value', d.order.testName, d.order.testCode, r.value, r.unit, r.referenceRange, r.flag)] : [];
  const imaging = d.order.category === 'IMAGING';
  const media = imaging
    ? d.files.filter((f) => f.contentType.startsWith('image/')).map((f) => w.add({
        resourceType: 'Media', id: uuidFrom(d.order.id, 'media', f.id), meta: { profile: [profile('Media')] }, status: 'completed',
        subject: patient, createdDateTime: instant(f.createdAt), content: { contentType: f.contentType, data: f.data.toString('base64'), title: f.title },
      }))
    : [];
  const pdfs = d.files.filter((f) => f.contentType === 'application/pdf');
  const report = {
    resourceType: 'DiagnosticReport', id: r.id, meta: { profile: [profile(imaging ? 'DiagnosticReportImaging' : 'DiagnosticReportLab')] },
    status: r.amended ? 'amended' : 'final',
    category: [text(imaging ? 'Imaging' : 'Laboratory')],
    code: d.order.testCode && LOINC_CODE.test(d.order.testCode)
      ? { coding: [{ system: LOINC, code: d.order.testCode, display: d.order.testName }], text: d.order.testName } : text(d.order.testName),
    subject: patient, issued: when, performer: [w.organization()], resultsInterpreter: [interpreter],
    ...(results.length ? { result: results } : {}),
    ...(media.length ? { media: media.map((m) => ({ link: m })) } : {}),
    ...(r.conclusion ? { conclusion: r.conclusion } : {}),
    ...(pdfs.length ? { presentedForm: pdfs.map((f) => ({ contentType: f.contentType, data: f.data.toString('base64'), title: f.title, creation: instant(f.createdAt) })) } : {}),
  };
  const reportRef = w.ref(report as Resource, true);
  // The profile allows one DocumentReference: the first PDF, typed as a laboratory report.
  const docRef = !imaging && pdfs[0]
    ? [w.ref({
        resourceType: 'DocumentReference', id: uuidFrom(d.order.id, 'report-pdf', pdfs[0].id), meta: { profile: [profile('DocumentReference')] },
        status: 'current', docStatus: 'final', type: coded(LAB_REPORT_DOC), subject: patient, date: instant(pdfs[0].createdAt),
        content: [{ attachment: { contentType: 'application/pdf', data: pdfs[0].data.toString('base64'), title: pdfs[0].title, creation: instant(pdfs[0].createdAt) } }],
      }, true)]
    : [];
  return w.bundle(w.composition({
    profile: 'DiagnosticReportRecord', type: coded(DOC.diagnosticReport), subject: patient, author: [interpreter],
    title: `Diagnostic report: ${d.order.testName}`,
    section: [section(d.order.testName, DOC.diagnosticReport, [reportRef, ...docRef])],
  }));
}

/** DischargeSummaryRecord for a final discharge summary. */
export function buildDischargeSummary(d: DischargeSummaryIn): Bundle {
  const w = new DocumentWriter(d, `discharge:${d.admission.id}`);
  const a = d.admission;
  const s = d.summary;
  const patient = w.patient();
  const author = w.practitioner(d.author);
  const encRef = { reference: `urn:uuid:${a.id}` };
  const finalDx = w.add({
    resourceType: 'Condition', id: uuidFrom(s.id, 'final-diagnosis'), meta: { profile: [profile('Condition')] },
    clinicalStatus: coded({ system: 'http://terminology.hl7.org/CodeSystem/condition-clinical', code: 'active', display: 'Active' }),
    code: text(s.finalDiagnosis), subject: patient, encounter: encRef,
  });
  w.add({
    resourceType: 'Encounter', id: a.id, meta: { profile: [profile('Encounter')] },
    identifier: [{ system: sys(d.idBase, 'admission'), value: a.id }],
    status: 'finished', class: { ...ENCOUNTER_CLASS.inpatient }, ...(a.department ? { serviceType: text(a.department) } : {}),
    subject: patient, participant: [{ individual: author }], period: { start: instant(a.admittedAt), end: instant(a.dischargedAt) },
    reasonCode: [text(a.reason)],
    diagnosis: [{ condition: finalDx, use: coded(CLINICAL_DIAGNOSIS), rank: 1 }],
    hospitalization: { dischargeDisposition: coded(DISCHARGE_DISPOSITION[s.disposition]!) },
    serviceProvider: w.organization(),
  });
  const complaints = s.presentingComplaints
    ? [w.add({
        resourceType: 'Condition', id: uuidFrom(s.id, 'presenting'), meta: { profile: [profile('Condition')] },
        clinicalStatus: coded({ system: 'http://terminology.hl7.org/CodeSystem/condition-clinical', code: 'active', display: 'Active' }),
        code: text(s.presentingComplaints), subject: patient, encounter: encRef,
      })]
    : [];
  const hist = historyEntries(w, d.history, false);
  const meds = s.medications.map((m) => w.medication(m, s.id, a.dischargedAt, d.author, 'active', encRef));
  const planText = [s.advice ? `Advice: ${s.advice}` : null, s.followUpDate ? `Review on ${s.followUpDate}` : null, s.followUpInstructions].filter(Boolean).join('\n');
  const plan = planText
    ? [w.add({
        resourceType: 'CarePlan', id: uuidFrom(s.id, 'care-plan'), meta: { profile: [profile('CarePlan')] }, status: 'active', intent: 'plan',
        title: 'Discharge advice and follow-up', description: planText, subject: patient, encounter: encRef, author,
        ...(s.followUpDate ? { period: { start: s.followUpDate } } : {}),
      })]
    : [];
  const condition = [
    `How the patient left: ${DISCHARGE_DISPOSITION[s.disposition]!.display}`,
    s.conditionAtDischarge ? `Condition at discharge: ${s.conditionAtDischarge.charAt(0)}${s.conditionAtDischarge.slice(1).toLowerCase()}` : null,
    a.ward || a.bed ? `Ward ${a.ward ?? '-'}, bed ${a.bed ?? '-'}` : null,
  ].filter(Boolean).join('\n');
  const sections = nonEmpty([
    section('Chief complaints', DS_SECTIONS.chiefComplaints, complaints),
    section('Allergies', DS_SECTIONS.allergies, d.allergies.map((x) => w.allergy(x))),
    section('Medical history', DS_SECTIONS.medicalHistory, hist.medical),
    section('Family history', DS_SECTIONS.familyHistory, hist.family),
    section('Investigations', DS_SECTIONS.investigations, [], s.investigations),
    section('Medications', DS_SECTIONS.medications, meds),
    section('Procedures', DS_SECTIONS.procedures, [], s.procedures),
    section('Care plan', DS_SECTIONS.carePlan, plan),
    // Not defined by the profile; allowed after the defined sections.
    section('Final diagnosis', null, [finalDx]),
    section('Course in hospital', null, [], s.hospitalCourse),
    section('Condition at discharge', null, [], condition),
    ...(s.version > 1 && s.amendmentReason ? [section('Amendment', null, [], `Version ${s.version}: ${s.amendmentReason}`)] : []),
  ]);
  return w.bundle(w.composition({
    profile: 'DischargeSummaryRecord', type: coded(DOC.dischargeSummary), subject: patient, encounter: encRef, author: [author],
    title: 'Discharge Summary', section: sections,
  }));
}
