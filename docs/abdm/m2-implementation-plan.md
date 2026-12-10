# ABDM Milestone 2 (HIP): Analysis and Implementation Plan

Prepared 8 December 2026. **Status (10 December 2026): plan approved; steps 0 to 13 built (step 7 validated with the official HL7 validator, 0 errors, warnings listed in its note; steps 9 to 11 against the simulator only; see their Progress notes). See "Progress" under section 9.**

## 1. Summary

- The platform already has encounters, vitals, notes, diagnoses, prescriptions and laboratory results to build on.
- Missing entirely: admissions and discharge, medical history and allergies, file attachments, PDFs, clinical coding, FHIR, care contexts and all M2 APIs.
- M2 depends on M1, which has **only run against a simulator** and still lacks mandatory cases (find ABHA by mobile, login by Aadhaar number).
- M2 is a large build. It should be approved and delivered step by step.

## 2. Existing architecture

NestJS 11 and Prisma 7 on PostgreSQL; Next.js 16 web portal; Expo mobile app. Shared database with application-level tenant isolation, JWT sessions, a permission matrix, audit log, and an `abdm/` module from M1 (gateway client, field encryption, share callback, request log). No background job queue, file storage or PDF generation.

## 3. Feature inventory

| Feature | State | M2 work |
|---|---|---|
| Patients, UHID, facilities, users, roles | Working | Reuse |
| M1 ABHA links and addresses | Built, simulator only | Reuse; verify in sandbox |
| Appointments and OPD queue | Working | Reuse as visit source; no departments |
| Doctor records | Partial | `User` has no qualification, registration number or HPR ID |
| Encounter (consultation) | Working | Add department, chief complaint, examination, treatment plan, care context |
| Vitals | Partial | BP, pulse, temperature, SpO2, respiratory rate, height, weight exist; add BMI (computed) |
| Clinical notes | Working | Free text only; structure complaints and examination |
| Diagnoses with amendment history | Partial | Code is optional ICD-10-shaped text; add coding system and SNOMED CT |
| Prescriptions | Partial | No route, draft, edit, advice, PDF or print |
| Lab orders and results | Partial | One value per order; no multi-parameter results, imaging, attachments or LOINC |
| Medical history, allergies, surgeries, family history | Missing | New |
| Admission and discharge | Missing | New |
| Attachments and secure file storage | Missing | New |
| FHIR R4 | Missing | New |
| Care contexts, linking, discovery, data transfer | Missing | New |
| Consent artefact storage and validation (HIP side) | Missing | New |

## 4. Official M2 specification

Source: NHA M2 collection and reference pack (`docs.abdm.gov.in/skills/abdm-m2/`, catalogue 2026.09.16) and NRCeS FHIR guide 6.5.0 (FHIR 4.0.1). The `eka.care` links in the brief do not resolve.

### 4.1 Calls we make (gateway host)

| Purpose | Operation |
|---|---|
| Link token | `POST /api/hiecm/v3/token/generate-token` |
| HIP-initiated linking | `POST /api/hiecm/hip/v3/link/carecontext` |
| Linked context changed | `POST /api/hiecm/hip/v3/link/context/notify` |
| SMS with deep link | `POST /api/hiecm/hip/v3/link/patient/links/sms/notify2` |
| Discovery answer | `POST /api/hiecm/user-initiated-linking/v3/patient/care-context/on-discover` |
| Link init and confirm answers | `POST .../v3/link/care-context/on-init`, `.../on-confirm` |
| Consent notice acknowledgement | `POST /api/hiecm/consent/v3/request/hip/on-notify` |
| Data request acknowledgement | `POST /api/hiecm/data-flow/v3/health-information/hip/on-request` |
| Transfer status | `POST /api/hiecm/data-flow/v3/health-information/notify` |
| Bridge management | `PATCH /api/hiecm/gateway/v3/bridge/url`, `GET .../bridge-services` |

The encrypted records themselves go to the address named in the data request (listed as `/health-information/transfer`).

### 4.2 Callbacks ABDM calls on our bridge

`/api/v3/hip/token/on-generate-token`, `/api/v3/link/on_carecontext`, `/api/v3/links/context/on-notify`, `/api/v3/patients/sms/on-notify`, `/api/v3/hip/patient/care-context/discover`, `/api/v3/hip/link/care-context/init`, `/api/v3/hip/link/care-context/confirm`, `/api/v3/consent/request/hip/notify`, `/api/v3/hip/health-information/request`.

Request bodies, headers and error codes must be read page by page at the start of each step.

### 4.3 Rules that shape the design

- A link token is reused while valid (stated as 6 months). Repeated requests are refused as duplicates.
- Records should be linked **automatically once saved**.
- Care contexts: one per OPD visit and one per admission. The display name must not reveal diagnoses or results.
- Discovery matches on mobile number, then a fuzzy match on the results. Only unlinked contexts are returned.
- Encryption: ECDH on Curve25519, HKDF-SHA256, AES-256-GCM, fresh keys and nonce per transfer.
- Records must be NRCeS FHIR documents coded with SNOMED CT or LOINC.
- Mandatory test cases: record creation, HIP-initiated linking, user-initiated linking, SMS notification and data transfer.

### 4.4 Where the brief and the specification differ

| Brief | Finding | Proposal |
|---|---|---|
| EMR transformed to FHIR | NRCeS has no general "EMR record" document | History appears inside consultation and discharge documents |
| Five record areas | NRCeS also defines Immunization, Wellness, Health Document and Invoice records | Out of scope unless you ask |
| HIP heartbeat monitoring | No such operation in the M2 pack read | Do not invent it; confirm with NHA |
| Secure callback verification | Signature keys are not published | Same three checks as M1, plus a written query |
| "Verify consent" | The artefact carries its own signature; how to verify it is not yet confirmed | Resolve before step 11 |

## 5. Proposed design

```
backend/src/
  emr/           history, allergies, examination, admissions, discharge, attachments, PDF
  fhir/          mappers, document bundles, terminology, reference checks
  abdm/hip/      care contexts, link tokens, linking, discovery, consent, transfer, callbacks
  jobs/          PostgreSQL job queue and worker
```

- **Jobs:** nearly every M2 flow is asynchronous, so a durable queue with retries comes first. No new infrastructure.
- **State machines:** care context linking is Not linked, Initiated, Pending verification, Linked, Failed, Expired. "Linked" only on ABDM confirmation.
- **Callbacks** can arrive out of order or twice: stored, deduplicated, applied only if the transition is legal.
- **Bundles** are generated from finalized records only, validated, versioned and stored encrypted.
- **Files:** a storage interface, encrypted local disk in development, private object storage in production. No public URLs.
- **Data push:** the destination address comes from outside, so require HTTPS and block internal network addresses.

## 6. Database proposal (additive only)

| New | Purpose |
|---|---|
| `PractitionerProfile` | qualification, registration number, HPR ID |
| `Department` | facility departments |
| `MedicalHistoryEntry`, `Allergy` | conditions, surgeries, family history, allergies |
| `ConsultationDetail` | complaints, symptoms, examination, treatment plan |
| `Admission`, `DischargeSummary` | inpatient episode |
| `DiagnosticReport`, `DiagnosticObservation`, `Attachment` | grouped and multi-value reports, imaging, files |
| `CareContext`, `CareContextRecord` | episode and its records |
| `FhirBundle` | version, profile, validation result, encrypted content |
| `LinkToken`, `LinkSession`, `DiscoveryRequest` | linking |
| `ConsentArtefact`, `HealthInfoRequest`, `HealthInfoTransfer` | consent and transfer |
| `Job` | queue |

Reused: `Patient`, `Tenant`, `Facility`, `User`, `Appointment`, `Encounter`, `Vital`, `Diagnosis`, `Prescription`, `LabOrder`, `LabResult`, `PatientAbha`, `AbdmCallback`, `AbdmLog`, `AuditLog`.

## 7. Compatibility decisions

- `POST /encounters/:id/prescriptions` keeps creating an active prescription, as the pharmacy expects. Drafts get a separate flow and never appear in the pharmacy queue.
- Existing columns and response fields are only added to, never renamed or removed.
- Lab approval remains the point of finalisation. Today an amendment hides the result until re-approval; after sharing, an amendment must also send a change notification.
- The mobile app is not changed.

## 8. Security

New permissions per record type; attachments served only through authorised requests; consent checked at the time of sending (status, expiry, date range, record types, care contexts); revocation honoured immediately; no record content in logs; a transfer is "sent" only on a success response. Row-level security, retention policy and key rotation are still outstanding from M1 and matter more with clinical records.

## 9. Delivery steps

Each step ends with tests, the full regression suite and your approval.

| Step | Work | Needs from outside |
|---|---|---|
| 0 | Git, CI, fix the web token-refresh logout, decide on the Next.js upgrade | |
| 1 | Missing M1 mandatory cases; job queue | |
| 2 | EMR: practitioner details, history, allergies, examination | Clinical review of fields |
| 3 | Prescriptions: draft, route, advice, versions, PDF, print | |
| 4 | Diagnostic reports and attachments | Storage choice |
| 5 | OPD consultation completion | |
| 6 | Admission and discharge summary | Confirm scope |
| 7 | FHIR documents and validation | Java for the HL7 validator; terminology access |
| 8 | Care contexts | |
| 9 | HIP-initiated linking and SMS | Sandbox keys, bridge URL, facility ID |
| 10 | Discovery and user-initiated linking | PHR sandbox app; OTP SMS provider |
| 11 | Consent and encrypted transfer | Encryption interoperability test |
| 12 | Monitoring dashboard | |
| 13 | Security review and regression report | |

Steps 0 to 8 can start without ABDM access. Steps 9 to 11 can be built against a simulator but are **not verified** until run in the sandbox.

**Regression baseline** (last run today, after M1): backend 153, web 18, mobile 64 tests passing; builds succeed. It will be re-run before any change.

### Progress

**Step 2, EMR foundation (9 December 2026).** Not yet reviewed by a clinician.

| Area | What exists |
|---|---|
| Practitioner details | Qualification, registration number and council, specialty, optional 14-digit HPR ID, for doctors only. Edited by a hospital admin from Users & Staff. A registration number can belong to only one doctor in a hospital. |
| Allergies | Substance, optional SNOMED code, type, reaction, severity, criticality, status. Recorded by doctors and nurses. |
| History | Medical conditions, past surgeries, family history (relative required) and medication history. |
| Corrections | A correction never overwrites: it creates a new version with a reason and marks the old one replaced. Only one correction can replace a given version. "Show changes" lists the earlier versions. |
| Consultation | Chief complaints with duration, symptoms, physical examination, observations and treatment plan, per encounter. Only the encounter's doctor can edit. After the encounter is completed, an edit is an amendment and needs a reason. Earlier versions are kept. |
| Vitals | Height added; BMI calculated for each vitals entry that records both weight and height. |
| Screens | Web: professional details form (Users & Staff); allergies and history panel with add and correct (Clinical Records). Mobile: allergies and conditions card with quick add, findings section, height and BMI on the consultation screen. |
| Audit | Reading the record and every change is audited, without clinical text in the audit log. |

These are the inputs for the OPConsultRecord sections ChiefComplaints, Allergies, MedicalHistory, FamilyHistory and PhysicalExamination (NRCeS FHIR IG 6.5.0). FHIR mapping is step 7.

Tests after step 2: backend 194, web 22, mobile 72 passing; web and backend builds and the Android bundle succeed; browser checks of the new web screens pass.

**Step 3, prescriptions (9 December 2026).**

| Area | What exists |
|---|---|
| Draft | `POST /encounters/:id/prescriptions` with `draft: true` saves a draft. Without it, the call issues directly as before. A draft is invisible to the pharmacy, cannot be dispensed or printed, and blocks completing the encounter until it is issued or discarded. `PUT /prescriptions/:id/draft`, `POST /prescriptions/:id/issue`, `DELETE /prescriptions/:id/draft`. |
| Route and timing | Per medicine: route (by mouth, topical, inhaled, eye, ear, nose, injections and others) and timing (before, after or with food, empty stomach, bedtime, when needed). Medicines keep the order the doctor wrote them in. |
| Advice | General advice to the patient on the prescription. |
| Revision | `POST /prescriptions/:id/revise` with a reason replaces an issued prescription that has not been dispensed, also after the visit is closed. The old version is cancelled and marked replaced; the new version points to it. Partly dispensed prescriptions cannot be revised. |
| Pharmacy safety | Dispensing now uses an allow-list (active or partly dispensed only), so a draft or any future status can never be dispensed. |
| PDF and print | `GET /prescriptions/:id/pdf` for clinical staff and pharmacists. It shows the hospital, doctor's registration, patient age and sex, allergies, diagnosis, medicines, advice and follow-up, with a signature line. Cancelled and replaced versions carry "NOT VALID" on every page. Printing is audited. The web shows "Rx PDF" links in Clinical Records and "Print" in the pharmacy queue; the browser's PDF viewer prints. |
| Mobile | Save as draft, continue a draft, issue, discard, revise with a reason, route and timing choices, remove a medicine from the list, advice. |

Known limits: the PDF uses the standard Helvetica font, so names written in non-Latin scripts (for example Devanagari) print as "?"; adding a Unicode font is a follow-up. Mobile cannot print; print from the web. The PDF writer is in-house (no new dependency).

Tests after step 3: backend 212, web 23, mobile 77 passing; builds and the Android bundle succeed; browser checks pass, including printing through the web proxy.

**Step 4, diagnostic reports and attachments (9 December 2026).** Storage: encrypted files on the server's disk (approved).

| Area | What exists |
|---|---|
| Order type | Each order is Laboratory, Imaging or Other. Doctors choose Laboratory or Imaging when ordering on mobile. |
| Structured results | A result can hold up to 50 parameters (name, optional LOINC code, value, unit, reference range, flag) and a written report (conclusion), or a single value as before. The order's flag becomes Critical if any parameter is critical. Amendments keep the earlier version, as before. |
| Report files | `POST /lab-orders/:id/attachments` (lab staff, while processing or awaiting approval) and `POST /encounters/:id/attachments` (doctors and nurses, while the visit is open, for example reports the patient brought). One PDF, PNG or JPEG per upload, up to 10 MB. The type is checked from the file's bytes, not its name. |
| Storage | Files are encrypted (AES-256-GCM) and stored under `FILE_STORAGE_DIR` (default `storage/files`). The key is derived from `FILE_DATA_KEY`, or from `ABDM_DATA_KEY` when that is not set. Without a key, uploads fail with 503 rather than storing plain files. The database keeps the name, type, size and SHA-256. |
| Who sees what | Lab staff see results and files at every stage. Clinicians see them only after approval; before that the API answers 404 for the file. `GET /attachments/:id` serves a file with `nosniff` and a sandboxing content policy. |
| Removal | `POST /attachments/:id/remove` with a reason, by the uploader only, and only before approval (lab files) or while the visit is open (visit documents). Files are hidden, not destroyed. |
| Audit | Upload, download and removal are audited. |
| Screens | Web, Laboratory: each order opens a panel to collect the sample, start processing, enter parameters and report text, attach and remove files, approve (a different person from the one who entered the result) and amend. Web, Clinical Records: "Reports" on each visit shows approved results, their files and the visit documents, and lets doctors and nurses add documents. Mobile: parameters, report text and the number of attached files; imaging orders take a written report. |

These are the inputs for DiagnosticReportRecord (DiagnosticReport with Observations, the report text and the attached PDF or image). FHIR mapping is step 7.

Known limits: DICOM images are not accepted, only PDF, PNG and JPEG. Files cannot be uploaded or opened from the mobile app; it shows how many there are and points to the web. Encrypted files cannot yet be moved to a new key (key rotation is open, as for ABHA data). Back up `FILE_STORAGE_DIR` together with the database.

Tests after step 4: backend 225, web 25, mobile 77 passing; builds and the Android bundle succeed; browser checks pass, including upload through the web proxy, a disguised file being refused, the doctor not seeing the result or file before approval, and the file arriving byte for byte with its protective headers.

**Step 5, OPD consultation completion (9 December 2026).**

| Area | What exists |
|---|---|
| Departments | `GET/POST /departments`, `PATCH /departments/:id`. Per facility, unique name, can be deactivated. Any staff of the facility can read the active ones; hospital admins manage them (Facilities, "Departments"). A doctor may set the department when starting or completing an encounter; it must belong to the encounter's facility and be active. Shown in Clinical Records history. |
| Completion check | `GET /encounters/:id/completion-check` (the encounter's doctor, while open). **Blockers** stop completion: no diagnosis, or a draft prescription. **Warnings** never block: no chief complaint, no examination, no vitals, no diagnosis code, no department, investigations not yet approved. `POST /encounters/:id/complete` applies the same blockers and returns the warnings. |
| Diagnosis coding | Diagnoses keep a coding system (ICD-10, SNOMED CT or other) with the code; a code given without one is stored as ICD-10, since codes are checked to be ICD-10-shaped. Codes are not validated against a terminology server (step 7). |
| Follow-up date | "Not in the past" now uses the facility's calendar day instead of the UTC day (an old open bug; it let yesterday through in India before 05:30). |
| Screens | Web: Departments panel on Facilities; department column in history. Mobile: the finish screen shows the check, lists what is missing, and offers a department. |

Not done, on purpose: blocking completion on missing complaint or examination. NRCeS OPConsultRecord marks no clinical section as mandatory as far as we know, and blocking would change how doctors work today. Revisit with the clinician review. Mobile has no screen for managing departments, and the web has no screen to start or complete encounters (doctors do that on mobile).

Tests after step 5: backend 231, web 25, mobile 77 passing; builds and the Android bundle succeed; browser checks pass, with the earlier ones re-run.

**Step 6, admission and discharge (9 December 2026).** Basic inpatient episode, as agreed: no bed management, nursing chart, inpatient orders or inpatient billing.

| Area | What exists |
|---|---|
| Admission | `POST /admissions` with patient, facility, attending doctor (a doctor of that facility), reason, optional department, ward and bed. The time defaults to now; a late entry may be up to 7 days back, never in the future. A patient can have only one current admission (enforced by a partial unique index). `GET /admissions` (census by facility, status, patient), `GET /admissions/:id`. |
| Transfer and cancel | `PATCH /admissions/:id` changes ward, bed, department or attending doctor (transfer of care). `POST /admissions/:id/cancel` with a reason, for an admission recorded in error. |
| Discharge summary | Written by the attending doctor only. `PUT /admissions/:id/discharge-summary` saves the draft (all fields each time), `DELETE` discards it. Fields: presenting complaints, final diagnosis, course in hospital, procedures, key investigations, disposition (home, referred, against medical advice, deceased), condition at discharge, medicines on discharge (with route and timing), advice, follow-up date and instructions. |
| Discharge | `POST /admissions/:id/discharge` makes the draft final and ends the stay in one transaction. It needs final diagnosis, course in hospital, disposition, and condition at discharge (not for a death). |
| Amendment | `POST /discharge-summaries/:id/amend` with a reason, by the attending doctor or the author. Creates the next version; the earlier one is kept and marked replaced. |
| PDF | `GET /discharge-summaries/:id/pdf`, final versions only, for clinical staff. Hospital, patient, admission and discharge times, length of stay, place, allergies, all sections, medicines table, the doctor's registration and a signature line. A replaced version carries "REPLACED - NOT VALID" on every page. Printing is audited. |
| Who sees what | New permissions: `admission:read` (doctors, nurses, reception, hospital admin), `admission:manage` (doctors, nurses, reception), `discharge:write` (doctors). The census has no clinical text; the summary needs `clinical:read`. A draft is visible only to the attending doctor. |
| Screens | Web: new Admissions page (admit, transfer, cancel, write the summary, discharge, print, amend, earlier versions); Clinical Records lists the patient's stays with the summary PDF. Mobile: not changed. |

**Deploying:** the new permissions reach existing roles only when the role matrix is synced (`npm run db:seed`, or `seedRolesAndPermissions`). Done on the development database.

**Also fixed:** closing a dialog opened from inside another dialog (for example "Remove file" in a lab report, or the discharge confirmation) also closed the outer one. The web `Modal` now reacts only to its own dialog closing. This affected step 4's screens; the step 4 browser check now covers it.

These are the inputs for DischargeSummaryRecord (NRCeS FHIR IG). FHIR mapping is step 7.

Known limits: no bed or ward master (free text), no inpatient vitals, notes, orders or billing; mobile has no admission screens. The PDF uses the standard Helvetica font (non-Latin names print as "?"), as for prescriptions.

Tests after step 6: backend 240, web 25, mobile 77 passing; builds succeed (no mobile change, so the Android bundle was not rebuilt); browser checks pass, with the earlier ones re-run. The backend test timeout was raised to 20 seconds because one suite's setup was close to the 5-second default on a busy machine.

**Step 7, FHIR documents (9 December 2026).** Source: NRCeS FHIR IG `ndhm.in#6.5.0` (FHIR 4.0.1), package and official examples downloaded from nrces.in.

| Area | What exists |
|---|---|
| Documents | `OPConsultRecord` (completed visit), `PrescriptionRecord` (each issued prescription), `DiagnosticReportRecord` (each approved lab or imaging order, with parameters as Observations, report PDFs, images as Media), `DischargeSummaryRecord` (final discharge summary). Document bundles with `urn:uuid` references, NRCeS profiles in `meta.profile`, XHTML narrative where a section has no structured entries. Code in `backend/src/fhir/`. |
| Coding | A code is sent only where we hold a real one: ICD-10 or SNOMED codes entered by staff, LOINC codes on lab parameters, the fixed codes of the profiles, and codes that appear in the NRCeS value sets or official examples (for example Oral route `26643006`, vital-sign LOINC codes, Encounter class AMB/IMP). Everything else (medicine names, most routes, dose timings, complaints) is text, which the profiles allow. No code is invented. |
| When | Generated by the job queue when a record becomes final, and again when it changes (diagnosis or consultation amended after the visit, prescription revised, lab result re-approved, summary amended). Unchanged data does not create a new version. A record that stops being final (cancelled or replaced prescription, lab result under amendment) withdraws its document, keeping the reason. |
| Storage | `FhirDocument`: one current version per record, earlier versions kept. The bundle is encrypted (AES-256-GCM, key derived from `ABDM_DATA_KEY`, bound to the bundle id). |
| Checks | Every document gets a **structural pre-check** against the NRCeS profiles (cardinality, fixed values, reference targets, section slices, resolvable references, complete codings, narrative). Its rules are extracted from the IG package by `backend/scripts/fhir/extract-constraints.mjs` into `src/fhir/nrces-constraints.json`. Tried against the official NRCeS examples: it found no false errors and flagged one real inconsistency in the OPConsult example (its follow-up section uses a different code from the profile). |
| Official validation | `FHIR_VALIDATOR_JAR` (HL7 `validator_cli.jar`), `FHIR_IG_PACKAGE` (NRCeS `package.tgz`) and optionally `JAVA_BIN` turn on the official HL7 validator as a background job, run with `-tx n/a` so no data goes to a terminology server. Without them the status is "Not validated". |
| API and screen | `GET /fhir-documents?patientId=` or `?sourceType=&sourceId=`, `GET /fhir-documents/:id` (decrypted bundle, audited), `POST /fhir-documents/generate`. Clinical staff only, facility-scoped. Clinical Records shows a "Health records (FHIR)" panel with each document's checks. Nothing is shared with ABDM yet (steps 8 to 11). |

**Official validator run (10 December 2026):** HL7 validator 7.0.10, FHIR 4.0.1, NRCeS `ndhm.in#6.5.0`, no terminology server. First run on six documents: 0 errors, but 47 narrative warnings (`dom-6`) and 4 "observation without performer". A second run on richer documents (several medicines, imaging with an image, follow-up date, vitals, allergies, history, an attached file, a discharge summary) found **real defects that the first six did not show**, all fixed: every resource now has a generated narrative (with `lang`); every observation names its performer (vital signs: whoever recorded them); the follow-up Appointment now has an end as well as a start (NRCeS wants a start, FHIR app-2 wants both); the discharge summary no longer carries past-medication history, which its profile has no section for (it was an orphan entry and an invalid section type). Result now: **11 documents, 0 errors**, and the only warnings left (about 30) are the validator saying it cannot check UCUM units and the language tag without a terminology server. A terminology server is not reachable from this network, and none should receive patient data, so we check those codes ourselves: we emit a closed set (8 UCUM units and `en-IN`, listed in `src/fhir/terminology-allowlist.json`), and a unit test and the gate fail on any other. Other terminology (SNOMED, LOINC, ICD-10 membership and displays) is **not** checked by the validator in this setup and has not been validated.

**To keep it that way:** `npm run fhir:validate` (in `backend/`) builds the documents (all five types from fixtures, plus the whole journey through the API) and runs the official validator. It fails on any error and on any warning except the terminology ones. It needs Java 17+, `FHIR_VALIDATOR_JAR` and `FHIR_IG_PACKAGE`; the validator downloads its base FHIR packages on first use (in a restricted network, unpack them into `~/.fhir/packages`). Unit tests also check, without Java, that every resource has a narrative and every observation a performer, and that every entry is reachable from the Composition. Run the gate before every release and after any change to `src/fhir/documents.ts`. Documents already stored keep the version they were built with; new documents and new versions use the fixed builder.

Known limits: where a code comes from staff (ICD-10, SNOMED, LOINC), its `display` is the text they entered, not the terminology's own display, because we have no terminology server; the official validator may warn about that. A lab report needs a written conclusion and an imaging report needs an image to meet the NRCeS profiles; without them the document is generated but fails the pre-check, and the reason is shown. The follow-up appointment in a consultation document carries the review date at midnight, since doctors give a date, not a time.

Tests after step 7: backend 256, web 25, mobile 77 (unchanged) passing; builds succeed; browser checks pass, including generation through the job queue and reading a bundle through the web proxy.

**Step 8, care contexts (9 December 2026).** Source: the NHA M2 reference pack (care contexts, HI types) and its Postman collection (linking message shape).

| Area | What exists |
|---|---|
| Care context | One per outpatient visit and one per admission (`CareContext`), created with the encounter or admission, so it exists before any record does. Existing visits were backfilled by the migration. |
| Reference number | A random UUID, unique, unrelated to internal ids. It is what ABDM and the patient's app will use to ask for the visit. |
| Display name | "OPD visit on 15 May 2030, Main Campus" or "Admission on 15 May 2030, Main Campus": visit type, day in the facility's time zone, facility. Never a diagnosis, result, medicine or department. The SQL backfill and the code produce the same text (checked for every month and across midnight IST). |
| Records | Each FHIR document now carries its care context and HI type (`OPConsultation`, `Prescription`, `DiagnosticReport`, `DischargeSummary`, spelled as NHA lists them). A document counts as a record of its visit only when it is current, passed the pre-check, and has not failed official validation. Following the NHA guidance, a visit with no such record is not linkable: linking it would promise records that do not exist. |
| Link status | `NOT_LINKED`, `INITIATED`, `PENDING_VERIFICATION`, `LINKED`, `FAILED`, `EXPIRED`, with the allowed transitions in code (`src/abdm/hip/care-contexts.ts`). `LINKED` can be reached only from an ABDM confirmation; a late or repeated callback that does not apply is ignored. Every care context is `NOT_LINKED` until step 9. |
| Grouping for ABDM | `groupForLinking` builds the `patient` array of the linking and discovery messages: one entry per HI type with its care contexts and count. Used from step 9. |
| Cancelled admission | Its care context is kept but inactive, and never offered for linking. |
| API and screens | `GET /patients/:id/care-contexts`, `GET /care-contexts/summary?facilityId=` for clinical staff and ABHA desk staff (no clinical content). Clinical Records shows the patient's visits as ABDM will see them; ABDM Integration shows, per facility, visits, visits with records, visits without records, and visits with records that no other facility can find yet. |


Tests after step 8: backend 262, web 25, mobile 77 (unchanged) passing; builds succeed; browser checks pass (see the step 8 note in the report about late-evening runs).

**Step 9, HIP-initiated linking and SMS (10 December 2026).** Source: the NHA M2 reference pack (requests, callbacks, headers, error list, test cases HIP_INTI_LINK_504/505 and HIP_INIT_NOTIFY_HIECM) and its design guidance. Built and tested against the simulator only; **not verified against the ABDM sandbox** (needs the sandbox client id and secret, a public bridge URL registered with ABDM, and a facility with an HFR id).

| Area | What exists |
|---|---|
| Calls | `POST /api/hiecm/v3/token/generate-token`, `/api/hiecm/hip/v3/link/carecontext` (with `X-LINK-TOKEN`), `/api/hiecm/hip/v3/link/context/notify`, `/api/hiecm/hip/v3/link/patient/links/sms/notify2`, through the existing ABDM client (gateway session token, `REQUEST-ID`, `TIMESTAMP`, `X-CM-ID`, `X-HIP-ID`). |
| Callbacks | `/api/v3/hip/token/on-generate-token`, `/api/v3/link/on_carecontext`, `/api/v3/links/context/on-notify`, `/api/v3/patients/sms/on-notify`. Each needs a bearer token, a `REQUEST-ID`, a recent `TIMESTAMP`, an `X-HIP-ID` we serve, and a `response.requestId` we sent for that kind of call and have not handled yet. Anything else is logged and dropped; a repeat is acknowledged and ignored. NHA publishes no key to verify the token, so the caller cannot be proven to be ABDM. |
| Automatic | Linking needs no click: when a visit gets a shareable record, the patient has a verified ABHA address and the facility is mapped to an HFR id, the system gets (or reuses) a link token and links the visit. A visit already linked that gets a new record is announced with context notify. A patient with no ABHA address gets ABDM's SMS with a deep link, once per visit. When a patient's ABHA is linked later, their visits with records are linked then. |
| Link token | Stored encrypted against the patient, HIP and ABHA address, reused for six months (the life the specification gives), never shown or logged. One request at a time per patient and address. ABDM codes that mean the token is unusable (ABDM-1026, 1038, 1062, 1063) retire it. |
| Never block | Every call is recorded (`HiecmRequest`) before it is sent, returns on ABDM's 202, and is completed by its callback. The desk's "Link now" returns at once. A call accepted and not answered within 10 minutes is marked "no answer", with the configuration cause named (no callback URL registered for this HIP), and its visits expire and can be tried again. |
| Refusals | A synchronous refusal is recorded as refused, never as waiting, with ABDM's code and message. An automatic attempt never repeats a refused token request (ABDM would answer `ABDM-1092`, duplicate, hiding the cause); only the desk retries, and the duplicate is explained. |
| Linked | A visit becomes LINKED only when `on_carecontext` carries `status` "Successfully Linked care context" with no error. `ABDM-1037` (count mismatch) and other errors leave it FAILED with the message. |
| Concurrency | Choosing the visits to link and recording the request happen under a database lock per patient and HIP, so two API instances can never send the same visit twice (found during testing). |
| Screens | Clinical Records: each visit's link state with the reason when it failed, when it was linked or the SMS sent, "Link now", and the list of ABDM calls for the patient with their answers and REQUEST-IDs. The ABHA address is shown; the SMS mobile is masked. |
| Simulator | In mock mode the simulator answers these calls with callbacks that go through the same checks. Its test values are documented in `mock-transport.ts`. |

To confirm in the sandbox: the exact callback bodies (only the fields named in the test pack are relied on: `linkToken`, `abhaAddress`, `status`, `acknowledgement.status`, `error`, `response.requestId`), whether the SMS `phoneNo` takes 10 digits, and whether callbacks carry `X-HIP-ID`.

Tests after step 9: backend 272, web 25, mobile 77 (unchanged) passing; builds succeed; browser checks pass, including automatic linking through the simulator and the SMS path.

**Step 10, discovery and user-initiated linking (10 December 2026).** Source: the NHA M2 reference pack (requests we receive, our on-discover, on-init and on-confirm answers, test cases USER_INIT_LINK_603 to 607). Built and tested against the simulator only; **not verified against the ABDM sandbox or a PHR app**.

| Area | What exists |
|---|---|
| Requests from ABDM | `/api/v3/hip/patient/care-context/discover`, `/api/v3/hip/link/care-context/init`, `/api/v3/hip/link/care-context/confirm`. Each needs a bearer token, `REQUEST-ID`, recent `TIMESTAMP` and an `X-HIP-ID` we serve; otherwise it is logged and dropped. It is stored whole (encrypted, with header names only, never values), acknowledged with 202 at once, and answered from the job queue with `response.requestId` set to its `REQUEST-ID`. The same request twice is answered once. |
| Discover | Searches the patient's verified mobile (and a UHID given as an unverified `MR` identifier), then narrows by name (spelling-tolerant), gender and a year of birth within five years. A patient holding a different verified ABHA address is someone else. Only the facility's unlinked visits that have shareable records are offered, grouped by HI type, with `matchedBy`. No match, more than one match, or nothing to offer is answered with an `error` and no `patient`; the specification names no code for these, so ours are marked `HIP-...` and never look like ABDM codes. |
| Link init | Accepts only visits we offered in that discovery transaction; an already linked one is refused with the documented `ABDM-1056`. **This system, not the gateway, sends the OTP** to the patient's registered mobile (6 digits, 10 minutes), stored only as a keyed hash. Answers with `link.referenceNumber`, `authenticationType` DIRECT and `meta` (MOBILE, OTP, expiry). |
| Link confirm | Checks `confirmation.linkRefNumber` and `token` (the OTP), with five attempts and an expiry. Answers with only the selected visits. A visit becomes LINKED only once ABDM accepts that confirmation. A wrong OTP answers with an error and lets the patient retry. |
| SMS provider | **None is integrated.** In mock mode a simulated sender stands in; elsewhere the OTP cannot be sent, and init answers `HIP-OTP-UNAVAILABLE` rather than pretend. An SMS provider is needed before this works in the sandbox (the open item from the plan). |
| After linking | A visit the patient linked is announced to ABDM when it gets a new record, using the ABHA address the patient linked with. |
| Screens | Clinical Records: "Requests from the patient's app" with what ABDM asked, what we answered, whether ABDM accepted it, and the outcome, beside the earlier ABDM call list. No OTP, token or clinical text is shown. |

To confirm in the sandbox: the real discover, init and confirm bodies (only fields the test pack names are read: `transactionId`, `patient.id`, `name`, `gender`, `yearOfBirth`, `verifiedIdentifiers`, `abhaAddress`, `confirmation.linkRefNumber`, `confirmation.token`), whether `X-HIP-ID` or `X-HIU-ID` names us on these requests (the code reads `X-HIP-ID`), the header the on-discover answer needs (`X-HIU-ID` per the collection), and the error code for no match.

Tests after step 10: backend 281, web 25, mobile 77 (unchanged) passing; builds succeed; browser checks pass.

**Step 11, consent and encrypted data transfer (10 December 2026).** Sources: the NHA M2 reference pack (consent notice, data request, on-notify, on-request, transfer, notification, test case HIP_INIT_SHARE_CARECONTEXT), the public ABDM operation pages for those calls, and the Fidelius reference tool (source and worked example, github.com/mgrmtech/fidelius-cli). Tested against the simulator only; **not verified against the ABDM sandbox, a PHR app or another system's decryption**.

| Area | What exists |
|---|---|
| Encryption | `src/abdm/hip/fidelius.ts`. **Not RFC 7748 X25519:** Fidelius uses BouncyCastle's "curve25519", which is Curve25519 written in short Weierstrass form, with 65-byte uncompressed public keys, so Node's built-in X25519 cannot interoperate (this was the plan's main risk and it is real). The curve arithmetic is in-house (BigInt). Shared secret = x coordinate; HKDF-SHA256 with the first 20 bytes of the nonces' XOR as salt and empty info; IV = last 12 bytes; AES-256-GCM, no additional data, tag appended, base64. **It reproduces the ciphertext of the Java tool's README worked example byte for byte**, and decrypts it; public keys are accepted as an uncompressed point or X.509, and are refused unless on the curve and in the large subgroup. Not constant time (a fresh key per page, never reused). A second check, decrypting our output with the Java tool itself, has not been run (Java was not run in this session). |
| Consent notice | `POST /api/v3/consent/request/hip/notify`: bearer token, `REQUEST-ID`, recent `TIMESTAMP`, an `X-HIP-ID` we serve. Stored whole (encrypted) with its signature (encrypted). Applied before it is answered, so a revocation is not queued behind a transfer. Accepted only if it names our HIP, our care contexts at that facility, one patient, and valid dates. A revoked or expired consent never returns to granted, even if its grant arrives later. Answered with `acknowledgement.status` OK and the consent id. |
| Signature | **Not verified.** NHA publishes no key or method; every consent is stored and shown as "signature not verified". This is an open question for NHA (it was already listed in section 4.4). |
| Data request | `POST /api/v3/hip/health-information/request`. Refused, with our own `HIP-...` code and the reason, unless: the consent is ours and granted, not revoked and not past its end (`dataEraseAt`, checked against the clock as well as notices); the requested dates lie inside the consented dates; the push address is safe; the key material is usable (ECDH, Curve25519, a valid point, a 32-byte nonce, not expired). Only then is it acknowledged (`ACKNOWLEDGED`) and records prepared. |
| What is sent | Only current, shareable documents of the consent's care contexts, of its HI types, whose visit date lies in the request's range. Nothing else leaves. |
| Push address | HTTPS only, no credentials, no internal or private addresses, at most 255 characters, and a host on the allow-list `ABDM_DATA_PUSH_HOSTS` (default `ndhm.gov.in,abdm.gov.in` outside mock mode), because the gateway token travels with each page. |
| Transfer | One page per record, each encrypted with fresh keys, with the MD5 of the content before encryption, to the HIU's address, with the gateway token. Consent is read from the database again **before every page**; a revocation mid-transfer stops the next page. A page the HIU refuses (4xx) stops the transfer; a temporary failure is retried by the queue, resuming after the last accepted page, up to three times. **TRANSFERRED is written only after the HIU accepted every page**; then ABDM is told (`TRANSFERRED`, per care context `DELIVERED`). A stopped transfer is reported with `FAILED` and `ERRORED`. |
| Screens | Clinical Records: "Consents and records shared (ABDM)": who asked, purpose, record types, dates covered, end date, status, "signature not verified", and each transfer with pages sent and the HIU host. No consent detail, signature or record content. |

**Java cross-check (10 December 2026):** NHA's reference tool (Fidelius CLI, upstream sources plus BouncyCastle 1.78.1, JDK 21) was built and run against `fidelius.ts`. It reproduces the README worked example exactly (this also confirms the curve, algorithm and provider constants we had to supply, as the upstream file with them is not in the download). With random keys: we encrypt and the Java tool decrypts, and the Java tool encrypts and we decrypt, for an ASCII sentence, Hindi text with symbols and emoji, and a 12 KB FHIR-like JSON; our key given raw and as X.509; for the same keys and nonces the two produce the identical ciphertext; a tampered ciphertext is not decrypted by either. 8 of 8 pass. Repeat with `npm run fidelius:crosscheck` (needs `FIDELIUS_SRC`, `FIDELIUS_BC_JAR` and a JDK; see `backend/scripts/fidelius-crosscheck.mjs`). This shows our code and NHA's tool agree; it does not show how a real HIU or the ABDM sandbox will treat our pages (key expiry, page size, the encoding in the push), which still needs the sandbox.

**Check against docs.abdm.gov.in/docs/hiecm/v3 (10 December 2026).** Read: the M2 index, errors, generate link token, link care context, context notify, SMS notify, on-discover, on-init, on-confirm, consent on-notify, data on-request, health-information notify, and the callbacks for token, consent notice, data request and transfer. Paths, headers, body fields, enums, the 6-month link-token life, the linked-status text, one record per page with fresh keys, MD5 checksum, page numbers from 0, and the HIP's `TRANSFERRED/FAILED` and `DELIVERED/ERRORED` values (which we had marked "to confirm") all agree with the code. One difference found and fixed: the pages for the consent notice, the data request and the token callback say the HIP answers **200 OK**; we answered 202, now 200. Not yet read: callbacks 02 to 07 (on-carecontext, links on-notify, sms on-notify, discover, init, confirm; we still answer 202 there), the M1 pages (11 use cases, errors, gateway session) and the Postman collections. Points left open: (a) link-token `name` must be letters plus ' , . - and space, and we send the registered name as it is, so a name with digits or other symbols is refused by ABDM and the visit does not link (the reason is shown); (b) the page says `/health-information/transfer` is "relative to the dataPushUrl" while we post to the dataPushUrl as given; (c) `nonce` is marked optional in the data request, we need it and refuse the request without one.

To confirm in the sandbox: the real consent notice for a revocation (whether `consentDetail` is present; we do not need it), the real data request body, the encoding of our public key in the transfer (we send the uncompressed point, as Fidelius does; the request carries X.509), the `keyMaterial.dhPublicKey.expiry` format (we send ISO 8601), whether `sessionStatus` FAILED and `hiStatus` ERRORED are accepted (the pack names only TRANSFERRED and DELIVERED), what the gateway token on the push is checked against, and how often a consent allows a transfer (`permission.frequency` is stored but **not enforced**).

Tests after step 11: backend 300, web 25, mobile 77 (unchanged) passing; builds succeed; browser checks pass.

**Step 12, monitoring (10 December 2026).**

| Area | What exists |
|---|---|
| Endpoint | `GET /abdm/monitoring?hours=1..720&facilityId=&tenantId=` for hospital admins (own hospital) and the platform (all hospitals, or one with `tenantId`). Counts, ages and reasons only: no patient names or identifiers, tokens or record content. |
| Needs attention | A ranked list (act now, check, for information), each with what to check. Rules: ABDM features off or credentials or callback address missing; background jobs off; facility with no HFR id; unanswered calls (ABDM accepted a call that expects a callback and did not answer within 10 minutes); ABDM requests we have not answered (over 2 minutes); our answers ABDM refused; calls ABDM refused, by code; visits that could not be linked; failed transfers; documents that fail the NRCeS profile or the official validator; callbacks our checks rejected; consents past their end without an expiry notice; unverified consent signatures; no SMS provider; job backlog and failed jobs (platform only). |
| Facts behind it | Readiness (mode, credentials, callback address, encryption key, jobs, SMS provider, official validator, push-host allow-list, per-facility HFR id, last successful call); traffic in and out per call with failures and average time; refusals by call and code; the visit funnel and the reasons linking failed; consents and transfers by status with reasons; document checks with the gaps most often found; the job queue per type with its oldest waiting job. |
| Scope | The job queue is shared by all hospitals and carries no hospital, so only the platform sees it. A hospital sees problems through its own requests, visits, transfers and documents. |
| Screen | ABDM Integration page: the dashboard above the existing status card, with a period selector, refreshing every 30 seconds. In simulated mode it says so and shows the SMS provider as "Simulated". |
| Not built, on purpose | **A "HIP heartbeat".** No such operation appears in the NHA M2 material read (section 4.4), so none is invented; "connected" still means a real call succeeded in the last 24 hours. No alert is sent anywhere (e-mail, SMS, pager): it is a screen to look at. No history beyond the period chosen. |

Known limits: log rows for requests rejected before we know which hospital they were for (for example an unknown facility id) have no hospital, so only the platform sees them. Two calls that wait for a callback but are not covered by the 10-minute expiry (new-record notice and SMS) stay "accepted" and appear under unanswered calls rather than being expired.

Tests after step 12: backend 309, web 25, mobile 77 (unchanged) passing; builds succeed; browser checks pass.

**Step 13, security review and regression (10 December 2026).** See `m2-security-review.md` (7 findings fixed, 11 risks documented) and `m2-regression-report.md` (backend 332 (incl. a 13-step full-journey test), web 25, mobile 77 passing; builds succeed; 12 browser checks pass, two needed a re-run). Nothing was committed.

## 10. Risks and open questions

| Risk | Effect |
|---|---|
| No sandbox credentials | No linking or transfer can be proven |
| Encryption interoperability | **Confirmed:** the reference tool does not use standard X25519; we implement its curve and match its worked example byte for byte. Still to do: decrypt our output with the Java tool, then in the PHR app |
| Official FHIR validator not yet run | Java 21 is installed and the validator jar downloaded, but it has not been run on our documents; pre-check only until then |
| SNOMED CT and LOINC access and licensing | Mandatory coding blocked. Check NRCeS terms |
| Linking OTP requires our own SMS sending | No SMS provider exists; step 10's patient-initiated linking cannot work outside the simulator until one is added |
| Clinical field design without a clinician | Rework |

### Decisions needed

1. Approve this plan, starting with steps 0 and 1?
2. Is a basic admission and discharge module acceptable, given there is no inpatient system today?
3. Which SMS provider and where will files and the platform be hosted?
4. Has ABDM sandbox access been applied for?
