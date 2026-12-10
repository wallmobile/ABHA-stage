/**
 * Codes used in the FHIR documents. Every coded value here comes from the NRCeS FHIR IG 6.5.0 package (fixed values
 * in its profiles, enumerated value sets, or its official examples), or is a core HL7 FHIR R4 code system value.
 * Anything we cannot code that way is sent as text only, which the profiles allow; we never invent a code.
 */

export const NRCES = 'https://nrces.in/ndhm/fhir/r4/StructureDefinition';
export const SCT = 'http://snomed.info/sct';
export const LOINC = 'http://loinc.org';
export const ICD10 = 'http://hl7.org/fhir/sid/icd-10';
export const UCUM = 'http://unitsofmeasure.org';
export const V2_0203 = 'http://terminology.hl7.org/CodeSystem/v2-0203';
export const NDHM_ID_TYPE = 'https://nrces.in/ndhm/fhir/r4/CodeSystem/ndhm-identifier-type-code';

export const profile = (name: string) => `${NRCES}/${name}`;

export interface Coding { system: string; code: string; display: string }
const c = (system: string, code: string, display: string): Coding => Object.freeze({ system, code, display });

/** Composition types and section codes: fixed values in the NRCeS profiles. */
export const DOC = {
  opConsult: c(SCT, '371530004', 'Clinical consultation report'),
  prescription: c(SCT, '440545006', 'Prescription record'),
  diagnosticReport: c(SCT, '721981007', 'Diagnostic studies report'), // in ndhm-diagnostic-report-type
  dischargeSummary: c(SCT, '373942005', 'Discharge summary'),
};

export const OP_SECTIONS = {
  chiefComplaints: c(SCT, '422843007', 'Chief complaint section'),
  physicalExamination: c(SCT, '425044008', 'Physical exam section'),
  allergies: c(SCT, '722446000', 'Allergy record'),
  medicalHistory: c(SCT, '371529009', 'History and physical report'),
  familyHistory: c(SCT, '422432008', 'Family history section'),
  investigationAdvice: c(SCT, '721963009', 'Order document'),
  medications: c(SCT, '721912009', 'Medication summary document'),
  followUp: c(SCT, '390906007', 'Follow-up encounter'),
  otherObservations: c(SCT, '404684003', 'Clinical finding'),
  documentReference: c(SCT, '371530004', 'Clinical consultation report'),
};

export const DS_SECTIONS = {
  chiefComplaints: c(SCT, '422843007', 'Chief complaint section'),
  allergies: c(SCT, '722446000', 'Allergy record'),
  medicalHistory: c(SCT, '1003642006', 'Past medical history section'),
  familyHistory: c(SCT, '422432008', 'Family history section'),
  investigations: c(SCT, '721981007', 'Diagnostic studies report'),
  medications: c(SCT, '1003606003', 'Medication history section'),
  procedures: c(SCT, '1003640003', 'History of past procedure section'),
  carePlan: c(SCT, '734163000', 'Care plan'),
};

/** Identifier types (HL7 v2-0203 and the NRCeS identifier type code system), as used in the NRCeS examples. */
export const ID_TYPE = {
  medicalRecord: c(V2_0203, 'MR', 'Medical record number'),
  medicalLicense: c(V2_0203, 'MD', 'Medical License number'),
  provider: c(V2_0203, 'PRN', 'Provider number'),
  abha: c(NDHM_ID_TYPE, 'ABHA', 'Ayushman Bharat Health Account (ABHA) ID'),
};
/** Identifier namespaces used by the NRCeS examples for ABDM-issued identifiers. */
export const ABDM_SYSTEMS = { abha: 'https://healthid.ndhm.gov.in', hpr: 'https://doctor.ndhm.gov.in', hfr: 'https://facility.ndhm.gov.in' };

export const ENCOUNTER_CLASS = {
  ambulatory: c('http://terminology.hl7.org/CodeSystem/v3-ActCode', 'AMB', 'ambulatory'),
  inpatient: c('http://terminology.hl7.org/CodeSystem/v3-ActCode', 'IMP', 'inpatient encounter'),
};
/** Encounter.diagnosis.use, from the NRCeS examples (ndhm-diagnosis-use). */
export const CLINICAL_DIAGNOSIS = c(SCT, '39154008', 'Clinical diagnosis');

/** Core FHIR R4 discharge-disposition codes. */
export const DISCHARGE_DISPOSITION: Record<string, Coding> = {
  ROUTINE: c('http://terminology.hl7.org/CodeSystem/discharge-disposition', 'home', 'Home'),
  REFERRED: c('http://terminology.hl7.org/CodeSystem/discharge-disposition', 'other-hcf', 'Other healthcare facility'),
  AGAINST_MEDICAL_ADVICE: c('http://terminology.hl7.org/CodeSystem/discharge-disposition', 'aadvice', 'Left against advice'),
  DECEASED: c('http://terminology.hl7.org/CodeSystem/discharge-disposition', 'exp', 'Expired'),
};

export const VITAL_SIGNS_CATEGORY = c('http://terminology.hl7.org/CodeSystem/observation-category', 'vital-signs', 'Vital Signs');

/** LOINC codes from the NRCeS ndhm-vital-signs value set and body-measurement examples. */
export const VITALS = {
  bloodPressure: c(LOINC, '85354-9', 'Blood pressure panel with all children optional'),
  systolic: c(LOINC, '8480-6', 'Systolic blood pressure'),
  diastolic: c(LOINC, '8462-4', 'Diastolic blood pressure'),
  heartRate: c(LOINC, '8867-4', 'Heart rate'),
  respiratoryRate: c(LOINC, '9279-1', 'Respiratory rate'),
  oxygenSaturation: c(LOINC, '2708-6', 'Oxygen saturation in Arterial blood'),
  temperature: c(LOINC, '61008-9', 'Body surface temperature'),
  weight: c(LOINC, '29463-7', 'Body weight'),
  height: c(LOINC, '8302-2', 'Body height'),
  bmi: c(LOINC, '39156-5', 'Body mass index (BMI) [Ratio]'),
};

/** Only the routes whose SNOMED codes appear in the NRCeS material; other routes are sent as text. */
export const ROUTE_CODES: Record<string, Coding> = {
  ORAL: c(SCT, '26643006', 'Oral Route'),
  TOPICAL: c(SCT, '6064005', 'Topical route'),
};

/** Core FHIR R4 v3-ObservationInterpretation codes. */
export const INTERPRETATION: Record<string, Coding> = {
  NORMAL: c('http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation', 'N', 'Normal'),
  LOW: c('http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation', 'L', 'Low'),
  HIGH: c('http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation', 'H', 'High'),
  CRITICAL: c('http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation', 'AA', 'Critical abnormal'),
};

/** Report documents: "Laboratory report", from the NRCeS examples. */
export const LAB_REPORT_DOC = c(SCT, '4241000179101', 'Laboratory report');

export const LOINC_CODE = /^\d{1,7}-\d$/;
export const ICD10_CODE = /^[A-Z][0-9A-Z.]{1,9}$/;
