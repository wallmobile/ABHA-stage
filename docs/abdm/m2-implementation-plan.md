# ABDM Milestone 2 (HIP): Analysis and Implementation Plan

Prepared 8 December 2026. **Status: awaiting approval. No application code has been changed for M2.**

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

## 10. Risks and open questions

| Risk | Effect |
|---|---|
| No sandbox credentials | No linking or transfer can be proven |
| Encryption interoperability: from general knowledge, ABDM's reference tool may not match Node's built-in X25519 | Records could be undecryptable. Test against the reference implementation first |
| Java is not installed here | FHIR profile validation cannot run until it is |
| SNOMED CT and LOINC access and licensing | Mandatory coding blocked. Check NRCeS terms |
| Linking OTP requires our own SMS sending | No SMS provider exists |
| Clinical field design without a clinician | Rework |

### Decisions needed

1. Approve this plan, starting with steps 0 and 1?
2. Is a basic admission and discharge module acceptable, given there is no inpatient system today?
3. Which SMS provider and where will files and the platform be hosted?
4. Has ABDM sandbox access been applied for?
