# ABDM M2 (HIP) regression report

Date: 10 December 2026. Branch `m2/step-1`. All work is uncommitted.
Scope: M2 only (HIP: ABHA, care contexts, linking, consent, data transfer, monitoring). No M3 or M4.

## 1. Test counts

| Area | Before M2 | After step 13 | Result |
|---|---|---|---|
| Backend (Jest, 40 suites, e2e + unit) | 153 | 344 (+2 skipped dump tests used by `fhir:validate`) | all pass |
| Web (Vitest) | 18 | 25 | all pass |
| Mobile (Jest) | 64 | 79 | all pass (two added for the date-of-birth fix below) |
| Backend build, web type check and build, mobile type check, Android bundle | pass | pass | all succeed |
| Browser checks (headless Edge, 12 scripts) | - | 12 of 12 | see section 3 |

## 2. What each step added (and how it was tested)

| Step | Area | Tested by |
|---|---|---|
| 0 | Git, CI, web token-refresh logout fix, Next.js pin | web tests |
| 1 | Missing M1 mandatory cases; job queue | e2e |
| 2 | EMR: practitioner details, history, allergies, examination | e2e, browser |
| 3 | Prescriptions: draft, route, advice, versions, PDF | e2e, browser |
| 4 | Diagnostic reports and attachments (encrypted files on disk) | e2e, browser |
| 5 | OPD consultation completion (web and mobile) | e2e, mobile jest, browser |
| 6 | Admission and discharge summary (versions, PDF) | e2e, browser |
| 7 | FHIR documents and validation (official validator: 0 errors on 11 documents, terminology not checked) | unit, e2e, browser |
| 8 | Care contexts | e2e, browser |
| 9 | HIP-initiated linking and SMS | e2e, browser (simulator) |
| 10 | Discovery and user-initiated linking | e2e, browser (simulator) |
| 11 | Consent and encrypted transfer (Fidelius-compatible) | unit (README vector), e2e, browser (simulator) |
| 12 | Monitoring dashboard | e2e (9), browser |
| 13 | Security review, fixes, this report | unit, e2e, route allow-list, browser |

## 3. Browser checks and the full-journey test

**Full-journey test** (`backend/test/full-journey.e2e-spec.ts`, 13 steps, one hospital, simulator): register patient with ABHA, OPD visit (history, allergy, vitals, findings, diagnosis, prescription, lab order, completion), automatic linking, lab result announced, FHIR documents, admission and discharge, patient-initiated linking with OTP, consent granted, encrypted transfer (each page decrypted, checksum and FHIR bundle checked), revoke, monitoring (no names or record content), other hospital sees nothing, audit trail. All pass. It found no product fault; two failures during writing were wrong assumptions in the test (payload field names; an admin gets 403, not 404, on clinical documents because the permission check comes first).

**Browser checks** (12 scripts): first full run, 10 of 12 passed; `step6-check` timed out once and passed on every re-run. `step11-check` failed once on "visit has records, not linked", and the same check failed in `step12-check` on a second full run. Cause: a visit's documents are built by one background job each, so a script that stopped waiting at the first record and then required two saw one. This is how the system is designed (records appear one after another; later ones are announced to ABDM), not a product fault. The wait condition in steps 10, 11 and 12 now waits for both records. After the fix all 12 pass (the last three re-run individually).

**Reception and doctor, through the real screens** (`flow-check.mjs`, headless Edge; the mobile app exported for the browser, plus the web app):
reception signs in on mobile, registers a patient, books an appointment (doctor, slot) and checks them in; the doctor signs in, finds the patient in the queue, opens the consultation, records vitals, findings, a diagnosis, a prescription and a lab order; then both sign in on the web (reception sees the visit as completed and has no clinical-records page; the doctor sees the visit, diagnosis and medicine in the patient record), and the visit has become a care context with consultation and prescription records. All pass.
Limits: on the browser build the native confirmation dialog (Alert) does not show, so "Complete encounter" was done by the server call after checking the button is offered. Android itself was not run (no device or emulator): the Android bundle builds and the unit tests pass.
Found and fixed: the mobile app showed a date of birth as a raw timestamp (`1991-08-17T00:00:00.000Z`) on four screens (consultation, patient list, patient detail, duplicate warning). It now shows `1991-08-17`.

**Linking race found and fixed** (while re-testing ABHA address linking). Two workers linking the same patient's visits at once could send the same visits to ABDM twice: the callback marks the request answered first and the visits linked a moment later, and in between a second worker saw neither a request waiting nor a linked visit. The claim step now also treats an answered request as taking the visit. Proven with a test that builds that exact state (it failed before the fix: 3 requests instead of 2). The suite that exposed it failed about once in six runs; it now passes 10 of 10. Two other failures from the same runs were test artefacts: with the clock frozen, requests made in one flow had the same time, so "newest first" was arbitrary. Test clock can now tick (`tickMs`), used by that suite only.

**Decided and fixed: only a verified ABHA address links records.** An address that arrived only through Scan and Share is self-declared; linking used it anyway. Linking now uses only addresses ABDM verified (ABHA login or creation). A patient with only a self-declared address is treated like one with none: ABDM's SMS with a deep link, and the patient links the visit themselves (or it links once the address is verified). Test added; with the fix removed it fails.

**QR Scan and Share re-checked** (`scan-check.mjs`, real screens): the counter QR on screen is read back pixel by pixel and is exactly the published link (`.../share-profile?hip-id=...&counter-id=...`); a disabled counter refuses shares; callbacks without bearer token, for an unknown facility or counter are refused; a repeated REQUEST-ID adds no second row; a new patient is registered and gets a token, the acknowledgement reaches ABDM; the same person at another counter gets a new token and the same record; a look-alike waits for a staff choice, a patient is never given a second ABHA number (refusal shown), and "same patient" attaches the address as not verified. All pass. Added: a test that a Scan and Share patient's visits wait for a verified address and then link; a clear message when the counter QR address is not configured (production has no default); settings tests. No flow was broken; the full regression (backend 338, web 25, browser checks) passes.

**FHIR defects found by the official validator and fixed:** missing narrative on every resource, observations without performer, follow-up Appointment with a start but no end, discharge summary carrying an entry its profile has no section for. Five unit tests now guard these (narrative, performer, reachability, pre-check, escaping) and `npm run fhir:validate` runs the real validator. The browser check for step 8 had a timing flake (it read the summary before the second record existed); it now waits for both counts and passes 3 of 3.

## 4. Mutation proofs (fix reverted, test fails, fix restored)

Done for the critical rules: consent re-check before every page, revoke mid-transfer, push-URL allow-list, OTP limits, error redaction, response headers, production env guard.

## 5. Security review (step 13)

Full list in `m2-security-review.md`. Seven findings fixed (error text leaking details, redirects followed on outbound calls, OTP request flooding, missing response headers, unsafe production settings, public-route allow-list test, dependency updates done narrowly). Eleven remaining risks are documented there.

## 6. Not confirmed / simulator only

- Everything in steps 9 to 11 ran against our simulator only. No ABDM sandbox credentials, public callback address or HFR id were available.
- Callback authenticity cannot be verified (NHA publishes no signing key). We check bearer token, request id, timestamp, facility id and that the response matches a request we sent.
- Consent signature is shown as "not verified".
- Encryption matches the Java reference tool (Fidelius CLI) in both directions with random keys and unicode and large payloads (8 of 8; `npm run fidelius:crosscheck`). Not shown: how the ABDM sandbox or a real HIU treats our pages.
- FHIR: the official HL7 validator passes 11 documents (all five types, richer content) with 0 errors; its only remaining warnings are UCUM and language codes it cannot check without a terminology server, which we check ourselves against a closed list (8 units, `en-IN`; unit test and gate). SNOMED, LOINC and ICD-10 are not validated. `npm run fhir:validate` repeats the check.
- No SMS provider: OTP sending is simulated.
- npm audit: 43 advisories (12 high, 0 critical), mostly tooling. A blanket `npm audit fix` was rejected because it changed 225 packages.
- No pen-test, no load test, no row-level security, no key rotation, no retention/erasure policy.

## 7. How to rerun

1. Start the database: `npm run db:dev -w @hms/backend` (leave running).
2. Backend: `cd backend && npm test` and `npm run build`.
3. Web: `cd frontend && npx tsc --noEmit -p . && npx vitest run && npm run build`.
4. Mobile: `cd mobile && npx tsc --noEmit && npx jest` and an Android bundle export.
5. Run suites and browser checks one at a time: they share the `hms_test` database.
