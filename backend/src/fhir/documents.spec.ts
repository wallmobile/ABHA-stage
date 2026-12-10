import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { checkDocument } from './conformance';
import {
  buildDiagnosticReport, buildDischargeSummary, buildOpConsult, buildPrescription, uuidFrom, withNarrative,
  type Bundle, type DiagnosticReportIn, type Resource, type DocumentContext, type OpConsultIn,
} from './documents';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const at = new Date('2030-05-15T06:00:00Z');
const ctx: DocumentContext = {
  idBase: 'urn:hms:test-hospital', generatedAt: at, version: 1,
  organization: { id: id(1), name: 'Test Hospital, Main', hfrId: null, code: 'MAIN' },
  patient: { id: id(2), uhid: 'UH0000001', fullName: 'Asha Verma', gender: 'FEMALE', dateOfBirth: new Date('1980-02-03T00:00:00Z'), phone: '+919800000001' },
};
const doctor = { id: id(3), fullName: 'Dr. Rao', qualification: 'MBBS, MD', registrationNumber: 'KMC-1', registrationCouncil: 'Karnataka Medical Council' };
const labTech = { id: id(4), fullName: 'Lab Technician' };
const allergy = { id: id(5), substance: 'Penicillin', code: null, category: 'MEDICATION', reaction: 'Hives', severity: 'SEVERE', criticality: 'HIGH', status: 'ACTIVE', recordedAt: at };
const history = [
  { id: id(6), kind: 'CONDITION', description: 'Type 2 diabetes', code: null, onset: '2015', relationship: null, status: 'ACTIVE', recordedAt: at },
  { id: id(7), kind: 'SURGERY', description: 'Appendicectomy', code: null, onset: '2001', relationship: null, status: 'RESOLVED', recordedAt: at },
  { id: id(8), kind: 'FAMILY', description: 'Hypertension', code: null, onset: null, relationship: 'Father', status: 'ACTIVE', recordedAt: at },
  { id: id(9), kind: 'MEDICATION', description: 'Metformin 500 mg', code: null, onset: null, relationship: null, status: 'ACTIVE', recordedAt: at },
];
const med = { id: id(10), medicineName: 'Paracetamol 500 mg', dose: '1 tablet', frequency: 'TID', durationDays: 3, quantity: 9, route: 'ORAL', timing: 'AFTER_FOOD', instructions: 'If fever' };

const opConsult = (): OpConsultIn => ({
  ...ctx,
  encounter: { id: id(20), startedAt: at, completedAt: new Date(at.getTime() + 900_000), department: 'General Medicine', doctor },
  complaints: [{ complaint: 'Fever', duration: '3 days' }, { complaint: 'Cough' }],
  symptoms: 'Body ache', examination: 'Throat congested', observations: null, treatmentPlan: 'Rest\nFluids',
  vitals: [{ id: id(21), recordedAt: at, recordedBy: labTech, systolic: 120, diastolic: 80, pulse: 88, respiratoryRate: 18, spo2: 98, temperatureC: 38.2, weightKg: 60, heightCm: 160 }],
  diagnoses: [
    { id: id(22), description: 'Viral fever', code: 'B34.9', codingSystem: 'ICD10', type: 'PRIMARY', createdAt: at },
    { id: id(23), description: 'Acute pharyngitis', code: null, codingSystem: null, type: 'SECONDARY', createdAt: at },
  ],
  allergies: [allergy], history,
  investigations: [{ id: id(24), testName: 'Complete blood count', priority: 'ROUTINE', status: 'APPROVED', createdAt: at, orderedBy: doctor }],
  prescriptions: [{ id: id(25), issuedAt: at, status: 'ACTIVE', items: [med, { ...med, id: id(26), medicineName: 'Cetirizine', route: 'NASAL', timing: null }] }],
  followUp: { date: '2030-05-22', instructions: 'Review if fever persists' },
  documents: [{ id: id(27), title: 'Old report', contentType: 'application/pdf', createdAt: at, data: Buffer.from('%PDF-1.4 test') }],
});
const lab = (over: Partial<DiagnosticReportIn['result']> = {}, category = 'LABORATORY', files: DiagnosticReportIn['files'] = []): DiagnosticReportIn => ({
  ...ctx,
  order: { id: id(30), testName: 'Complete blood count', testCode: null, category, createdAt: at },
  result: {
    id: id(31), value: 'Haemoglobin 9.1 g/dL (LOW)', unit: null, referenceRange: null, flag: 'LOW', conclusion: 'Microcytic anaemia', approvedAt: at, amended: false,
    components: [
      { id: id(32), name: 'Haemoglobin', code: '718-7', value: '9.1', unit: 'g/dL', referenceRange: '12-15', flag: 'LOW' },
      { id: id(33), name: 'Smear', code: null, value: 'Microcytic', unit: null, referenceRange: null, flag: null },
    ],
    ...over,
  },
  interpreter: labTech, files,
});
const errors = (b: Bundle) => checkDocument(b).filter((i) => i.severity === 'error');
const resources = (b: Bundle, type: string) => b.entry.map((e) => e.resource).filter((r) => r.resourceType === type) as Record<string, any>[];

describe('FHIR documents', () => {
  it('builds an OPConsultRecord that passes the structural pre-check', () => {
    const b = buildOpConsult(opConsult());
    expect(errors(b)).toEqual([]);
    const comp = b.entry[0]!.resource as Record<string, any>;
    expect(comp.type.coding[0]).toEqual({ system: 'http://snomed.info/sct', code: '371530004', display: 'Clinical consultation report' });
    expect(comp.section.map((s: any) => s.title)).toEqual([
      'Chief complaints', 'Physical examination', 'Allergies', 'Medical history', 'Family history', 'Investigation advice', 'Medications',
      'Follow-up', 'Other observations', 'Documents', 'Diagnosis', 'Treatment plan',
    ]);
    // Codes only where we have real ones: the ICD-10 diagnosis is coded, the uncoded one is text only.
    const dx = resources(b, 'Condition').find((c) => c.id === id(22))!;
    expect(dx.code.coding).toEqual([{ system: 'http://hl7.org/fhir/sid/icd-10', code: 'B34.9', display: 'Viral fever' }]);
    expect(resources(b, 'Condition').find((c) => c.id === id(23))!.code).toEqual({ text: 'Acute pharyngitis' });
    // Oral route has a verified SNOMED code; nasal goes as text.
    const routes = resources(b, 'MedicationRequest').map((m) => m.dosageInstruction[0].route);
    expect(routes).toEqual([
      { coding: [{ system: 'http://snomed.info/sct', code: '26643006', display: 'Oral Route' }], text: 'By mouth' },
      { text: 'In the nose' },
    ]);
    const bp = resources(b, 'Observation').find((o) => o.code.coding?.[0]?.code === '85354-9')!;
    expect(bp.component.map((c: any) => c.valueQuantity.value)).toEqual([120, 80]);
    expect(resources(b, 'Observation').find((o) => o.code.coding?.[0]?.code === '39156-5')!.valueQuantity.value).toBe(23.4);
    expect(resources(b, 'Patient')[0]!.identifier[0]).toMatchObject({ system: 'urn:hms:test-hospital:uhid', value: 'UH0000001' });
    expect(b.entry.filter((e) => e.resource.resourceType === 'Patient')).toHaveLength(1); // added once, referenced everywhere
  });

  it('keeps resource ids stable across versions and changes only the document ids', () => {
    const v1 = buildOpConsult(opConsult());
    const v2 = buildOpConsult({ ...opConsult(), version: 2 });
    expect(v2.id).not.toBe(v1.id);
    expect(v2.entry[0]!.resource.id).not.toBe(v1.entry[0]!.resource.id);
    expect(v2.entry.slice(1).map((e) => e.fullUrl)).toEqual(v1.entry.slice(1).map((e) => e.fullUrl));
    expect(uuidFrom('a', 'b')).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it('includes the ABHA number and the HFR id only when they exist', () => {
    const b = buildPrescription({
      ...ctx, patient: { ...ctx.patient, abhaNumber: '91-1234-5678-9012' }, organization: { ...ctx.organization, hfrId: 'IN2910000001' },
      rx: { id: id(40), version: 1, status: 'ACTIVE', issuedAt: at, advice: 'Rest' }, doctor: { ...doctor, hprId: '71234567890123' }, items: [med],
    });
    expect(errors(b)).toEqual([]);
    expect(resources(b, 'Patient')[0]!.identifier[1]).toMatchObject({ system: 'https://healthid.ndhm.gov.in', value: '91-1234-5678-9012' });
    expect(resources(b, 'Organization')[0]!.identifier[0]).toMatchObject({ system: 'https://facility.ndhm.gov.in', value: 'IN2910000001' });
    expect(resources(b, 'Practitioner')[0]!.identifier[0]).toMatchObject({ system: 'https://doctor.ndhm.gov.in', value: '71234567890123' });
    const section = (b.entry[0]!.resource as any).section[0];
    expect(section.entry[0].type).toBe('MedicationRequest');
    expect(section.text.div).toContain('Advice: Rest');
  });

  it('builds a lab DiagnosticReportRecord with LOINC-coded parameters and the report PDF', () => {
    const pdf = { id: id(34), title: 'CBC printout', contentType: 'application/pdf', createdAt: at, data: Buffer.from('%PDF-1.4 cbc') };
    const b = buildDiagnosticReport(lab({}, 'LABORATORY', [pdf]));
    expect(errors(b)).toEqual([]);
    const report = resources(b, 'DiagnosticReport')[0]!;
    expect(report.meta.profile[0]).toMatch(/DiagnosticReportLab$/);
    expect(report.result).toHaveLength(2);
    const hb = resources(b, 'Observation').find((o) => o.id && o.code.text === 'Haemoglobin')!;
    expect(hb.code.coding[0]).toEqual({ system: 'http://loinc.org', code: '718-7', display: 'Haemoglobin' });
    expect(hb.valueQuantity).toEqual({ value: 9.1, unit: 'g/dL' });
    expect(hb.interpretation[0].coding[0].code).toBe('L');
    expect(report.presentedForm[0].data).toBe(Buffer.from('%PDF-1.4 cbc').toString('base64'));
    expect((b.entry[0]!.resource as any).section[0].entry.map((e: any) => e.type)).toEqual(['DiagnosticReport', 'DocumentReference']);
  });

  it('reports what the NRCeS profiles require but the record lacks', () => {
    const noConclusion = errors(buildDiagnosticReport(lab({ conclusion: null })));
    expect(noConclusion.map((i) => i.message)).toContain('DiagnosticReport.conclusion is required (DiagnosticReportLab)');
    const imagingNoImage = errors(buildDiagnosticReport(lab({ components: [], value: 'Normal study', conclusion: 'Normal study' }, 'IMAGING')));
    expect(imagingNoImage.map((i) => i.message)).toContain('DiagnosticReport.media is required (DiagnosticReportImaging)');
    const image = { id: id(35), title: 'Chest film', contentType: 'image/png', createdAt: at, data: Buffer.from([0x89, 0x50]) };
    expect(errors(buildDiagnosticReport(lab({ components: [], value: 'Normal study', conclusion: 'Normal study' }, 'IMAGING', [image])))).toEqual([]);
  });

  it('catches a broken document: wrong fixed code, dangling reference, coding without display', () => {
    const b = buildPrescription({ ...ctx, rx: { id: id(40), version: 1, status: 'ACTIVE', issuedAt: at, advice: null }, doctor, items: [med] });
    const comp = b.entry[0]!.resource as any;
    comp.type.coding[0].code = '000000';
    comp.author[0].reference = 'urn:uuid:' + id(99);
    (b.entry.find((e) => e.resource.resourceType === 'Patient')!.resource as any).identifier[0].type.coding[0].display = '';
    const msgs = errors(b).map((i) => i.message);
    expect(msgs).toEqual(expect.arrayContaining([
      'Composition.type.coding.code must be "440545006" (PrescriptionRecord)',
      `Composition.author points to urn:uuid:${id(99)}, which is not in the bundle`,
      'Coding has no display',
    ]));
  });

  it('builds a DischargeSummaryRecord, with the disposition coded and narrative sections at the end', () => {
    const b = buildDischargeSummary({
      ...ctx,
      admission: { id: id(50), admittedAt: at, dischargedAt: new Date(at.getTime() + 4 * 86_400_000), reason: 'Pneumonia', department: 'Medicine', ward: 'W3', bed: '7' },
      summary: {
        id: id(51), version: 2, presentingComplaints: 'Fever, breathlessness', finalDiagnosis: 'Community-acquired pneumonia', hospitalCourse: 'IV antibiotics\nImproved',
        procedures: null, investigations: 'Chest X-ray: consolidation', conditionAtDischarge: 'IMPROVED', disposition: 'ROUTINE', advice: 'Fluids',
        followUpDate: '2030-05-26', followUpInstructions: null, medications: [med], amendmentReason: 'Advice corrected',
      },
      author: doctor, allergies: [allergy], history,
    });
    expect(errors(b)).toEqual([]);
    const enc = resources(b, 'Encounter')[0]!;
    expect(enc.class.code).toBe('IMP');
    expect(enc.hospitalization.dischargeDisposition.coding[0]).toMatchObject({ code: 'home' });
    const titles = (b.entry[0]!.resource as any).section.map((s: any) => s.title);
    expect(titles).toEqual(['Chief complaints', 'Allergies', 'Medical history', 'Family history', 'Investigations', 'Medications', 'Care plan',
      'Final diagnosis', 'Course in hospital', 'Condition at discharge', 'Amendment']);
  });

  it('writes XHTML narrative with the text escaped', () => {
    const b = buildPrescription({ ...ctx, rx: { id: id(40), version: 1, status: 'ACTIVE', issuedAt: at, advice: 'Avoid <script> & "cold" drinks' }, doctor, items: [med] });
    const div = (b.entry[0]!.resource as any).section[0].text.div as string;
    expect(div).toBe('<div xmlns="http://www.w3.org/1999/xhtml" lang="en-IN" xml:lang="en-IN"><p>Advice: Avoid &lt;script&gt; &amp; &quot;cold&quot; drinks</p></div>');
  });

  // Rules the official HL7 validator reported as warnings; they must not come back in any document type.
  describe('rules from the official validator', () => {
    const all = (): Record<string, Bundle> => ({
      opConsult: buildOpConsult(opConsult()),
      prescription: buildPrescription({ ...ctx, rx: { id: id(40), version: 1, status: 'ACTIVE', issuedAt: at, advice: 'Fluids' }, doctor, items: [med, { ...med, id: id(41), medicineName: 'Cetirizine' }] }),
      lab: buildDiagnosticReport(lab()),
      imaging: buildDiagnosticReport(lab({ components: [], value: 'Normal study', conclusion: 'Normal study' }, 'IMAGING', [{ id: id(60), title: 'Chest X-ray', contentType: 'image/png', createdAt: at, data: Buffer.from('png') }])),
      discharge: buildDischargeSummary({
        ...ctx,
        admission: { id: id(50), admittedAt: at, dischargedAt: new Date(at.getTime() + 86_400_000), reason: 'Pneumonia', department: 'Medicine', ward: null, bed: null },
        summary: {
          id: id(51), version: 1, presentingComplaints: 'Fever', finalDiagnosis: 'Pneumonia', hospitalCourse: 'Improved', procedures: null, investigations: null,
          conditionAtDischarge: 'IMPROVED', disposition: 'ROUTINE', advice: null, followUpDate: null, followUpInstructions: null, medications: [med], amendmentReason: null,
        },
        author: doctor, allergies: [allergy], history,
      }),
    });

    it('gives every resource a readable narrative (dom-6)', () => {
      for (const [name, b] of Object.entries(all())) {
        for (const e of b.entry) {
          const text = (e.resource as { text?: { status?: string; div?: string } }).text;
          expect({ name, type: e.resource.resourceType, ok: !!text && text.status === 'generated' && /<p>.+<\/p>/.test(text.div ?? '') }).toEqual({ name, type: e.resource.resourceType, ok: true });
        }
      }
    });

    it('narrative says what the resource says and nothing it does not hold', () => {
      const b = all().opConsult;
      const div = (type: string) => (resources(b, type)[0]!.text.div as string);
      expect(div('Patient')).toContain('Asha Verma');
      expect(div('Condition')).toMatch(/Viral fever|Fever/);
      expect(div('MedicationRequest')).toContain('Paracetamol 500 mg');
      expect(JSON.stringify(b)).not.toMatch(/undefined|\[object Object\]|NaN/);
    });

    it('keeps a narrative a resource already has, and escapes what it adds', () => {
      const b = all().prescription;
      const comp = b.entry[0]!.resource as any;
      expect(comp.section[0].text.div).toContain('Advice: Fluids');
      const injected = withNarrative<Resource>({ resourceType: 'Condition', id: id(99), code: { text: '<b>x</b> & y' } });
      expect(injected.text).toBeDefined();
      expect((injected.text as { div: string }).div).toContain('&lt;b&gt;x&lt;/b&gt; &amp; y');
      expect(withNarrative(injected)).toBe(injected);
    });

    it('names a performer on every observation (vital signs, examination, symptoms, lab values)', () => {
      for (const [name, b] of Object.entries(all())) {
        const observations = resources(b, 'Observation');
        expect(name === 'opConsult' ? observations.length : 1).toBeGreaterThan(0);
        for (const o of observations) expect({ name, id: o.id, performer: Array.isArray(o.performer) && o.performer.length > 0 }).toEqual({ name, id: o.id, performer: true });
      }
    });

    // `npm run fhir:validate` sets FHIR_DUMP_DIR and runs the official validator on these files; otherwise this does nothing.
    (process.env.FHIR_DUMP_DIR ? it : it.skip)('writes the documents for the official validator', () => {
      mkdirSync(process.env.FHIR_DUMP_DIR!, { recursive: true });
      for (const [name, b] of Object.entries(all())) writeFileSync(`${process.env.FHIR_DUMP_DIR}/unit-${name}.json`, JSON.stringify(b, null, 2));
    });

    it('leaves no resource unreachable from the Composition (R4 3.3.1)', () => {
      const reachable = (b: Bundle) => {
        const byUrl = new Map(b.entry.map((e) => [e.fullUrl, e.resource]));
        const seen = new Set<string>([b.entry[0]!.fullUrl]);
        const walk = (v: unknown): void => {
          if (Array.isArray(v)) return v.forEach(walk);
          if (v && typeof v === 'object') {
            const o = v as Record<string, unknown>;
            if (typeof o.reference === 'string' && byUrl.has(o.reference) && !seen.has(o.reference)) { seen.add(o.reference); walk(byUrl.get(o.reference)); }
            Object.values(o).forEach(walk);
          }
        };
        walk(b.entry[0]!.resource);
        return b.entry.filter((e) => !seen.has(e.fullUrl)).map((e) => `${e.resource.resourceType}/${e.resource.id}`);
      };
      for (const [name, b] of Object.entries(all())) expect({ name, unreachable: reachable(b) }).toEqual({ name, unreachable: [] });
    });

    it('emits only UCUM codes and languages that we have checked (the validator cannot, without a terminology server)', () => {
      const allow = JSON.parse(readFileSync(`${__dirname}/terminology-allowlist.json`, 'utf8')) as { ucum: string[]; languagePattern: string; languages: string[] };
      const ucum = new Set<string>();
      const languages = new Set<string>();
      const walk = (v: unknown): void => {
        if (Array.isArray(v)) return v.forEach(walk);
        if (v && typeof v === 'object') {
          const o = v as Record<string, unknown>;
          if (o.system === 'http://unitsofmeasure.org' && typeof o.code === 'string') ucum.add(o.code);
          if (typeof o.language === 'string') languages.add(o.language);
          Object.values(o).forEach(walk);
        }
      };
      Object.values(all()).forEach(walk);
      // The fixtures use every vital sign, so every unit the builders can emit is seen here.
      expect([...ucum].sort()).toEqual(expect.arrayContaining(['mm[Hg]', '/min', '%', 'Cel', 'kg', 'cm', 'kg/m2', 'd']));
      for (const code of ucum) expect({ code, allowed: allow.ucum.includes(code) }).toEqual({ code, allowed: true });
      for (const l of languages) expect({ l, allowed: allow.languages.includes(l) && new RegExp(allow.languagePattern).test(l) }).toEqual({ l, allowed: true });
    });

    it('still passes the structural pre-check with the narrative added', () => {
      for (const b of Object.values(all())) expect(errors(b)).toEqual([]);
    });
  });
});
