# ABDM Gap Analysis

Read-only audit. Prepared 2026-12-11 on branch `m2/step-1`. No code, migration or data was changed. This is the only file added.

## 0. Scope, method and honesty notes

- **Nothing here is certified.** M1, M2 and M3 run only against the internal simulator (`ABDM_MODE=mock`). Not one call has reached the real ABDM sandbox. The 406 backend tests prove our rules and our reading of the specification. They do **not** prove ABDM accepts our requests.
- Code was read directly (paths below). The official pages at `docs.abdm.gov.in/docs/hiecm/v3/` were read by a fetch agent. Where a page was **not** read, the item says "unverified". Where code and a page disagree, it is listed in section 5.
- Sandbox credentials are assumed **not** to exist.
- The existing skill snapshot (`.claude/skills/abdm-m1`, generated 2026-09-16) is older than the live docs. Re-check it before M1 test runs.
- Pages read: landing, M2 milestone and API index, bridge PATCH, authentication reference, M3 milestone and API index, consent init, on-init, notify, health-information request, M4 milestone, registries, HFR, going live. Not read: HPR page, M4 endpoint pages, M2/M3 sibling endpoint pages (status, fetch, on-fetch, on-status, transfer status), M2 data-transfer push page, all M1 endpoint pages, test-case pages.

## 1. Repository inventory (Step 1)

| Layer | What exists | Location |
|---|---|---|
| NestJS ABDM module | `AbdmModule` with controllers `AbdmController`, `AbhaController`, `ScanShareController`, `CallbackController`; providers `AbdmSettings`, `FieldCrypto`, `AbdmClient`, `AbhaService`, `ScanShareService`, clock, mock, fetch | `backend/src/abdm/abdm.module.ts` |
| M2 HIP (registered in `app.module.ts`) | `HipLinkingService`, `UserLinkingService`, `DataFlowService`, `CareContextsService`, `HiecmCallbackController`, `CareContextsController`, Fidelius, discovery, consent rules, OTP sender | `backend/src/abdm/hip/` |
| M3 HIU | `HiuService`, `HiuController`, `HiuCallbackController`, `HiuDataPushController`, `hiu-rules.ts` | `backend/src/abdm/hiu/` |
| ABDM client | `AbdmClient` (token, RSA encrypt, all calls), `ABHA_CREATE_API` endpoint list, error mapper | `backend/src/abdm/client/abdm-client.ts`, `api/abha-create.api.ts`, `client/errors.ts` |
| Simulator | `createMockAbdm()` | `backend/src/abdm/client/mock-transport.ts` (429 lines) |
| FHIR | document builders, validator, NRCeS constraints, terminology allow-list | `backend/src/fhir/` |
| Background jobs | PostgreSQL job queue (`Job` model, `abdm.transfer` job) | `backend/src/jobs/`, `hip/data-flow.service.ts` |
| Prisma (ABDM) | `PatientAbha`, `PatientAbhaAddress`, `AbhaSession`, `AbdmFacility`, `AbdmCounter`, `ScanShareRequest`, `AbdmCallback`, `AbdmLog`, `Job`, `FhirDocument`, `CareContext`, `Consent`, `DataTransfer`, `HiuConsentRequest`, `HiuConsentArtefact`, `HiuDataRequest`, `HiuRecord` | `backend/prisma/schema.prisma` |
| Migrations | `20261208000000_abdm_m1` through `20261219090000_hiu_consent_flow` (9 ABDM-related) | `backend/prisma/migrations/` |
| Web screens | `/abha` (create, login, find, card, mobile update, face, facility mapping, link to patient), `/abdm` (status, care contexts, monitoring), `/abdm/records` (HIU desk) | `frontend/src/app/(app)/abha`, `abdm`; `frontend/src/features/abha`, `abdm` |
| Mobile screens | `abha/create` (consent, Aadhaar OTP, mobile OTP, address, result) only | `mobile-app/src/app/abha/create.tsx`, `src/features/abha/*` |
| ABDM tests | `abdm-m1.e2e-spec`, `care-contexts.e2e-spec`, `fhir.e2e-spec`, `hip-linking.e2e-spec`, `hiu-m3.e2e-spec`; unit specs for rules, fidelius (incl. a Java-vector spec), discovery, consent rules, settings, hiu rules; mobile `abha-consent`, `abha-otp-flow`; web `abha-create.test.ts`, `address-rules.test.ts` | various |
| Docs | `docs/abdm/m1-implementation.md`, `m2-implementation-plan.md`, `m2-regression-report.md`, `m2-security-review.md`, `m3-hiu-implementation.md`, `technical-assessment.md` | `docs/abdm/` |

Public (unauthenticated) ABDM-facing routes: 6 in `HiuCallbackController`/`HiuDataPushController`, 11 in `HiecmCallbackController`, 1 in `CallbackController` (scan-and-share). Guarded by `route-security.spec.ts`.

## 2. Summary

| Milestone | Code | Real sandbox | Verdict |
|---|---|---|---|
| M1 ABHA | Broad, careful | Never run | Simulator-validated only |
| M2 HIP | Broad | Never run | Simulator-validated only; blocked by bridge registration, callback auth, SMS OTP |
| M3 HIU | Built 2026-12-11 | Never run | Simulator-validated only; `keyValue` encoding ambiguous in ABDM docs (I-1) |
| M4 Registry | **Nothing** (only a manual `hipId` field) | n/a | Missing |
| Patient app/portal | **Nothing** | n/a | Missing |
| Production readiness | No Docker/nginx, no STQC/WASA, no secret manager | n/a | Not started |

The three biggest risks, in order: (1) inbound callbacks are not authenticated, only checked for the presence of a bearer string; (2) the bridge URL is never registered with ABDM, so no callback can ever arrive; (3) the `keyValue` encoding is ambiguous in ABDM's docs (schema says X.509 SubjectPublicKeyInfo, its example is a raw point); both forms are now readable and the HIU request sends X.509, to be settled in the sandbox.

---

## 3. Simulator dependencies (Step 3)

Every item below must be replaced or proven against the real sandbox.

| ID | Item | Location | Detail | Replace with |
|---|---|---|---|---|
| S-1 | Whole simulator | `client/mock-transport.ts` | Fake gateway, ABHA, HIE-CM, consent and HIP; selected only when `ABDM_MODE=mock` (`abdm.module.ts:24`) | Real HTTP via `fetch` (already the non-mock branch). Keep mock for tests only |
| S-2 | Mock hosts and credentials | `settings.ts:9,45,46` | `https://mock.invalid`, `mock-client`, `mock-secret` defaults | Real `ABDM_CLIENT_ID/SECRET` (env validation already requires them outside mock) |
| S-3 | Fake gateway token | `mock-transport.ts:109` | Always `mock-gateway-token`, 1200 s | Real `POST /api/hiecm/gateway/v3/sessions` (client code exists, `abdm-client.ts:259`) |
| S-4 | Simulated OTPs | `mock-transport.ts` | `123456` valid, `000000` expired; mock mobile `9000012345` is "Aadhaar linked" | Real UIDAI/ABDM OTP; no code change but all tests must be re-run |
| S-5 | Aadhaar special values | `mock-transport.ts` | `999999999999` rate limited, `888888888888` unavailable, `777777777777` has ABHA, `555555555555` none | Real ABDM error codes; verify `client/errors.ts` mapping |
| S-6 | Fake ABHA/profile/card/QR | `mock-transport.ts` | Number derived from Aadhaar digits (`91-2345-6789-0124`); address `…@sbx`; fake card image | Real responses; verify `profile.ts` parsing against real payloads |
| S-7 | Fake RSA certificate | `mock-transport.ts` (cert route) | Generated key pair | Real `/abha/api/v3/profile/public/certificate` (client code exists) |
| S-8 | Fake link token, care-context link, notify | `mock-transport.ts:117,135,148` | Auto-accepts and fires callbacks | Real HIE-CM |
| S-9 | Fake consent flow | `mock-transport.ts:163-236` | ABHA address prefix decides outcome: `deny`, `expire`, `pending`, `two`, else grant | Real PHR-app consent decision |
| S-10 | Simulated HIP push | `mock-transport.ts:225` | Fake HIP encrypts two FHIR pages and posts to our push URL | Real HIPs |
| S-11 | Simulated callbacks | `mock-transport.ts:60-77` | Callback headers use `Bearer mock-hiecm` / `mock-hip` | Real gateway callbacks (token verification must exist first, G-1) |
| S-12 | `settled()` awaits | `linking.service.ts:93`, `hiu.service.ts:127,159,204` | Code waits for the simulator to finish before returning | Remove dependence; real flow is asynchronous (the UI must poll or push) |
| S-13 | Simulated SMS sender | `hip/otp-sender.ts` | `SimulatedOtpSender` in mock; `UnconfiguredOtpSender` otherwise | Real SMS provider (G-11) |
| S-14 | Mock-only relaxations | `settings.ts:52` | `dataPushHosts` is `null` (any HTTPS host) in mock | Must stay on the allow-list in sandbox/production (already so) |
| S-15 | Status screens | `abdm.controller.ts:41`, `monitoring.service.ts:92,156` | Show "simulated" in mock | Fine; confirm they show real "last successful call" |
| S-16 | Hardcoded constants that need NHA confirmation | `abha-create.api.ts:120` | consent `abha-enrollment` version `1.4` | Check against current NHA consent text before sandbox run |
| S-17 | Hardcoded sandbox hosts | `settings.ts:10` | `dev.abdm.gov.in`, `abhasbx.abdm.gov.in`, `phrsbx.abdm.gov.in`; **no production ABHA host** (`settings.ts:11`) | Configure via env; obtain production ABHA host from NHA |

**Mock tests are not ABDM tests.** `hiu-m3.e2e-spec`, `hip-linking.e2e-spec`, `abdm-m1.e2e-spec`, `care-contexts.e2e-spec` all run on the simulator.

---

## 4. Already completed (not simulator-dependent)

| Item | Location | Notes |
|---|---|---|
| Hospital operations (patients, OPD, EMR, lab, pharmacy, billing, discharge) | `backend/src/*` | Outside ABDM scope |
| Role-based access with ABDM permissions | `common/permissions.ts` | Admin has no clinical rights by design |
| Tenant isolation on ABDM data | all ABDM services filter by `tenantId`/`facilityId` | Tested in e2e |
| ABHA data encrypted at rest | `crypto.ts` `FieldCrypto` (AES-256-GCM, HKDF per purpose, keyed lookup hash) | See key management gap G-20 |
| Aadhaar never stored | `schema.prisma:876` comment; `AbhaSession` holds no Aadhaar | Verified by grep: no Aadhaar column |
| Outbound audit log | `send()` writes `AbdmLog` per call (no bodies) | |
| Redirect refusal on outbound calls | `abdm-client.ts:317` | |
| RSA-OAEP encryption of sensitive M1 fields, certificate cache | `crypto.ts:48`, `abdm-client.ts:275` | Algorithm taken from the certificate response |
| Fidelius-compatible ECDH/HKDF/AES-GCM | `hip/fidelius.ts` + `fidelius.spec.ts` (README vector) + `fidelius.java.spec.ts` | Strongest verified piece; checked against a published vector, not the live gateway |
| Push-URL host allow-list (SSRF guard) | `hip/consent-rules.ts:60` | |
| Replay protection on callbacks | `AbdmCallback` unique `requestId`, timestamp window | See G-1 for the missing authenticity layer |
| Forward-only consent state machine | `hiu-rules.ts` `canMove` | |
| FHIR bundles with NRCeS-aware validator | `backend/src/fhir/` | Own validator, not the official one (G-8) |
| Job queue for transfers | `jobs/`, `abdm.transfer` | |
| Web screens for M1/M2/M3 | `frontend/src/features/abha`, `abdm` | |

---

## 5. Incorrect or outdated implementation

| ID | Finding | Location | Evidence | Priority |
|---|---|---|---|---|
| I-1 | HIU `keyValue` encoding is ambiguous in ABDM's docs. Schema text (M2 page 09, M3 request page): Base64 **X.509 SubjectPublicKeyInfo**. The curl example on page 09 is a 65-byte **raw point** (valid on Fidelius's curve). We sent raw; as of 2026-12-11 the HIU request sends X.509 (schema text). The HIP push (M2 page 10) has no `keyValue` description and keeps raw. | `hiu.service.ts`, `hip/data-flow.service.ts`, `fidelius.ts` | Docs contradict themselves; Fidelius accepts both forms. **Not a confirmed defect**; settle in the sandbox | Medium (was rated Critical on the schema text alone; that overstated it) |
| I-2 | `curve: 'curve25519'` lowercase; the docs' prose says `Curve25519`, its own curl example uses lowercase | `hiu.service.ts:186` | Docs inconsistent | Medium, confirm in sandbox |
| I-3 | `X-HIU-ID` is sent on consent init (via `hiecm` extra headers), the docs list only REQUEST-ID, TIMESTAMP, X-CM-ID for init | `hiu.service.ts:~140` | Docs, consent init page | Low (extra header is probably harmless; confirm) |
| I-4 | Callback status codes: code answers 200 on some and 202 on others; docs disagree with themselves (callback pages say 200, M2 journey text says 202) | `hiecm-callback.controller.ts` | Docs | Medium, test in sandbox |
| I-5 | Consent request notify for the HIP: docs say the body "includes the signature"; consent artefact signature is not verified | `hip/consent-rules.ts`, `Consent.signature` enum exists | Docs M2 journey | High, verify what to check |
| I-6 | Stale README status table (says M2/M3 not started) | `README.md` | Seen in earlier session | Low |
| I-7 | Facility mapping is a manual API (`PUT /api/v1/abdm/facilities/:id {hipId}`) with no check that the id exists in HFR or is linked to our client id | `abdm.controller.ts`, `AbdmFacility.hipId` | No M4 client | High |
| I-8 | `skill` snapshot older than the live docs | `.claude/skills/abdm-m1` | generated 2026-09-16 | Low |

---

## 6. Gap register (Steps 4 to 9)

Format: ID, title. **Now** (code location and what exists). **Required**. **Depends on**. **Priority**. **Accept** (acceptance criteria). "Unverified" means the matching docs page was not read.

### 6.1 Cross-cutting and security

**G-1 Callback authenticity.** Now: every inbound handler only tests `/^Bearer \S+/` plus a timestamp window and a known facility (`linking.service.ts:272`, `user-linking.service.ts:98`, `data-flow.service.ts:89`, `hiu.service.ts:263`, `scan-share.service.ts:96`; push `hiu.service.ts:446`). The token is never validated. Anyone who can reach the URL with `Authorization: Bearer x` and a fresh timestamp and a real `X-HIP-ID` passes. Required: ask NHA how inbound callbacks are authenticated (the authentication reference describes the gateway access token only; no JWT/JWKS procedure was found, so this is **unknown**); implement the documented verification (signature, issuer, audience, expiry) or, until it is documented, a compensating control (reverse-proxy source allow-list agreed with NHA, plus a secret path segment per bridge). Depends on: NHA answer, G-2. Priority: **Critical**. Accept: a request with a forged or expired token is rejected 401 and logged; a real sandbox callback is accepted; tests use a signed token, not a string.

**G-2 Public HTTPS callback host.** Now: `ABDM_CALLBACK_BASE_URL` optional; no TLS or hosting. Required: public domain, valid TLS, reverse proxy, health route reachable. Priority: **Critical**. Accept: `curl https://<host>/api/v3/...` reaches the app from the internet.

**G-3 Bridge URL registration.** Now: nothing. grep finds no `bridge/url`. Docs: `PATCH /api/hiecm/gateway/v3/bridge/url` body `{url}`, headers Authorization, REQUEST-ID, TIMESTAMP, X-CM-ID, 202; verify with `GET /api/hiecm/gateway/v3/bridge-services`. Required: client methods `setBridgeUrl`, `getBridgeServices`; an admin action and a startup/readiness check; log result. Depends on: G-1, G-2, credentials. Priority: **Critical**. Accept: after the call, `bridge-services` returns our URL; ABDM sends a first callback to it.

**G-4 Production go-live host and CM id.** Now: production ABHA host unset (`settings.ts:11`). Docs: gateway `https://apis.abdm.gov.in`, `X-CM-ID` `abdm`. Required: confirm the production ABHA base URL with NHA. Priority: Medium (after sandbox).

**G-5 Client secret exposure.** Now: read from env only (`settings.ts`), not logged (`AbdmLog` stores no bodies/headers). `.env` is gitignored. Gap: no secret manager, no rotation, the secret lives in plain process memory and `backend/.env`. Required: secret manager in deployment, no secret in compose files, rotation runbook. Priority: High. Accept: secret never appears in logs, errors, Swagger or the repo; a scan finds none.

**G-6 Aadhaar handling.** Now: Aadhaar number encrypted with the ABDM RSA key in transit, held only in the session in memory, never persisted (verified). Gaps to check: request bodies in error paths and HTTP access logs (`safeErrorSummary` exists); mobile client keeps Aadhaar in component state. Required: a log-scrubbing test with a real-shaped payload; confirm Aadhaar is not in crash reports. Priority: High. Accept: automated test greps logs for the 12-digit value after a full flow.

**G-7 Tenant isolation and consent enforcement.** Now: services scope by tenant and facility; HIU `transferAllowed` re-checks consent on each page. Gap: HIP side `consentAllows` is verified against our stored consent, not the signed artefact (I-5). Priority: High.

**G-8 FHIR validity against the real validator.** Now: own validator and an NRCeS constraint file (`fhir/validator.ts`). Not proven against ABDM's checks. Required: validate sample bundles with the official NRCeS/HAPI profiles and in the ABDM sandbox. Priority: High. Accept: bundles of every supported HI type pass the NRCeS validator with zero errors.

**G-9 Replay protection.** Now: `REQUEST-ID` unique in `AbdmCallback`; timestamp window `MAX_CLOCK_SKEW_MS`. Gap: replay inside the window with a new REQUEST-ID is only stopped by G-1. Priority: Medium (becomes covered once G-1 is done).

**G-10 Audit logs.** Now: `AuditService` records reads of HIU records (`hiu.data.requested`, record views); `AbdmLog` records every outbound and inbound call. Gap: retention policy and tamper protection are not defined. Priority: Medium.

**G-11 SMS provider for user-initiated linking.** Now: `UnconfiguredOtpSender` (`otp-sender.ts`); outside mock mode, linking by the patient is answered "not configured". ABDM does not send this OTP: the HIP must. Required: integrate an SMS gateway (DLT-registered template in India), rate limits, delivery log without the OTP. Depends on: SMS vendor. Priority: **High** (blocks patient-initiated linking in sandbox). Accept: a real SMS reaches a test phone and the OTP verifies once.

**G-20 Key management.** Now: one `ABDM_DATA_KEY` (32 bytes base64) with HKDF sub-keys and a `v1.` ciphertext prefix; no rotation tooling; losing the key makes all ABHA and record data unreadable. Required: KMS or secret manager, rotation procedure (`v2` re-encrypt job), backup of the key separate from the database. Priority: High. Accept: rotation test re-encrypts all rows and old ciphertexts still decrypt during rollover.

### 6.2 M1 (Step 4)

Source of truth: `abdm-m1` skill and the NHA M1 collection. M1 endpoint pages were **not** re-read in this audit, so M1 paths below are as coded; they follow the published collection and must be re-checked against `docs.abdm.gov.in/docs/hiecm/v3/api/m1` before the sandbox run.

| ID | Capability | Now (location) | Required | Priority | Accept |
|---|---|---|---|---|---|
| M1-1 | ABHA creation by Aadhaar OTP | `AbdmClient.enrolRequestOtp/enrolByAadhaar` (`abdm-client.ts:86`), `abha.service.ts` | Run in sandbox; confirm consent code/version, `isNew=false` handling, error messages (CRT_ABHA_104..116) | **Critical** | NHA case list for the entity type passes with a recorded run |
| M1-2 | Communication mobile verification | `enrolMobileOtp/Verify` | As above | High | |
| M1-3 | ABHA address suggest/create | `addressSuggestions`, `createAddress` | Address rules (CRT_ABHA_112) re-checked | High | |
| M1-4 | Login: ABHA number, address, Aadhaar, mobile, find by mobile | `loginRequestOtp/Verify`, `loginVerifyUser`, `searchByMobile` | VRFY_ABHA_101..405 cases | High | |
| M1-5 | Profile retrieval | `profile()`, `profile.ts` | Parse real payload (names, address codes, photo) | High | |
| M1-6 | ABHA card | `card()` | Real KYC-verified account | Medium | |
| M1-7 | QR generation | `qrCode()` (`abdm-client.ts:207`) is the **ABHA QR** image only | Facility QR for Scan and Share handled in `scan-share.*`; verify both in sandbox | Medium | |
| M1-8 | Scan and Share | `scan-share.service.ts`, `CallbackController` `hip/patient/share`; `onShare` | Counter registration, token expiry, `on-share` ack; SHARE_PATIENT_PROFILE_701/702 | High | |
| M1-9 | Patient linking (one ABHA per patient) | `abha.service.ts`, `PatientAbha` | TAGGING_UNIQUEPATIENTID_UNIQUEABHANUMBER | High | |
| M1-10 | Face authentication | `faceInit/faceStatus/enrolByFace` | Optional case; sandbox | Low | |
| M1-11 | Update mobile | `profileMobileOtp/Verify` | Optional | Low | |
| M1-12 | Demographic auth, fingerprint/iris, driving licence, benefits | Not built | Optional unless the entity is government (demo auth is mandatory for government) | Low / Medium | |
| M1-13 | Logout/token lifetime handling | X-token kept in `AbhaSession` | Confirm expiry and revocation | Medium | |

### 6.3 M2 (Step 5)

| ID | Capability | Now | Required (docs) | Priority | Accept |
|---|---|---|---|---|---|
| M2-1 | HIP configuration | `AbdmFacility.hipId` unique; manual map | HIP id must be mapped to the client id (NHPR portal or M4 APIs); bridge registered (G-3) | **Critical** | A real callback arrives at the right facility |
| M2-2 | Link token | `POST /api/hiecm/v3/token/generate-token` (`linking.service.ts`); callback `hip/token/on-generate-token` | Sandbox run | High | |
| M2-3 | HIP-initiated care-context link | `POST /api/hiecm/hip/v3/link/carecontext` with `X-Link-Token`; callback `link/on_carecontext` | Header spelling `X-Link-Token` vs `X-LINK-TOKEN` per docs differs between pages; check | High | |
| M2-4 | Link notify | `…/link/context/notify`; `links/context/on-notify` | | Medium | |
| M2-5 | Discovery (user-initiated) | `hip/discovery.ts`; callback `hip/patient/care-context/discover`; response `user-initiated-linking/v3/patient/care-context/on-discover` | Matching rules (name, gender, year, mobile) vs docs | High | |
| M2-6 | Link init/confirm | `hip/link/care-context/init/confirm` + `on-init/on-confirm`; OTP by the HIP | SMS (G-11) | High | |
| M2-7 | Consent notify to HIP | `consent/request/hip/notify`, ack `consent/v3/request/hip/on-notify` | Signature handling (I-5) | High | |
| M2-8 | Health information request | `hip/health-information/request`, ack `…/hip/on-request` | | High | |
| M2-9 | Encrypted transfer | `fidelius.ts`, push via `AbdmClient.pushHealthInformation` to HIU `dataPushUrl` | Docs push page (callback 10) **not read**: confirm body schema, nonce length, checksum (MD5 used; verify), `keyMaterial` fields | **Critical** | A real HIU decrypts our page |
| M2-10 | Transfer notify | `…/data-flow/v3/health-information/notify` | | Medium | |
| M2-11 | SMS notify callback | `patients/sms/on-notify` | Docs say this path is not on our bridge; verify | Low | |
| M2-12 | FHIR bundles | `fhir/documents.ts` (OPD, prescription, discharge, diagnostic…) | G-8 | High | |
| M2-13 | Job/retry behaviour | `abdm.transfer` job | Backoff on 5xx from HIU; idempotency | Medium | |

### 6.4 M3 (Step 6)

| ID | Capability | Now | Required (docs) | Priority | Accept |
|---|---|---|---|---|---|
| M3-1 | HIU config | HIU id = `AbdmFacility.hipId` (`hiuOf`) | Facility needs an HIU bridge entry (type `HIU`) in HFR; HIP and HIU must be separate entries (M4 page) | **Critical** | |
| M3-2 | Consent init | `POST /api/hiecm/consent/v3/request/init`, body `consentInitBody` | Purpose codes CAREMGT/BTG/PUBHLTH/HPAYMT/DSRCH/PATRQT; accessMode VIEW/STORE/STREAM/QUERY; dates `…sss Z`; check `hiu-rules.ts` constants | High | |
| M3-3 | on-init callback | `hiu/consent/request/on-init` | | High | |
| M3-4 | Notify callback + on-notify | `hiu/consent/request/notify`, ack `…/request/hiu/on-notify` | Status enum GRANTED/EXPIRED/DENIED/REQUESTED/REVOKED | High | |
| M3-5 | Consent status | `consent/v3/request/status` / `on-status` | Path unverified (not read) | Medium | |
| M3-6 | Artefact fetch | `consent/v3/fetch` / `hiu/consent/on-fetch` | Path/method unverified (not read) | High | |
| M3-7 | Health info request | `data-flow/v3/health-information/request`, ack `hiu/health-information/on-request` | Fix I-1; `X-HIU-ID` required here | **Critical** | |
| M3-8 | Receive push | `hiu/data-push/:token` returns 202 | Bearer verified (G-1); our own secret in the URL | High | |
| M3-9 | Decrypt, checksum, FHIR check | `hiu-rules.ts readEntry` | Real HIP output | High | |
| M3-10 | Transfer status | **Not built**: `GET` health-information request status (docs page 07) | Build + 20-minute timeout handling | Medium | |
| M3-11 | Expiry and revocation | Forward-only state, `transferAllowed` on each page, REVOKED stops access | Docs: each fetch is a fresh check; ABDM-1062, ABDM-1112 | High | |
| M3-12 | Record retention | `dataEraseAt` stored; no purge job | Erase at `dataEraseAt` | **High** | A job deletes expired records and writes an audit row |
| M3-13 | Mobile screens | None | See 6.6 | Medium | |

### 6.5 M4 (Step 7)

No HFR or HPR integration exists. Only `AbdmFacility.hipId` (manually typed). Docs (pages read): sandbox base `https://apihspsbx.abdm.gov.in/v4/int/`; M4 has **no separate certification**.

| ID | Capability | Docs says | Priority |
|---|---|---|---|
| M4-1 | HFR facility registration | Needs an HPID with facility-manager role; HPR login `POST /v1/auth/authpassword`; dedupe `POST /search/address/filter/deduplicate`; basic info (returns `trackingId`), additional, detailed, submit (headers `x-hprid-auth`, `x-hprid-auth-verifier`); facility id `IN…` 12 chars. Spelling `x-hpird-auth` appears once, verify | High |
| M4-2 | Bridge linking | `POST /v1/bridges/MutipleHRPAddUpdateServices` with `facilityId`, `facilityName`, bridges `{bridgeId, hipName ≤15, type HIP\|HIU, active}`; one entry per type | **Critical** |
| M4-3 | HPR doctor registry | `register-professional-new`, `upload-document`, `update-professional-new`, `fetch-professional-info`; mobile encryption `RSA/ECB/PKCS1Padding` via `/v4/int/api/v1/auth/cert` (different padding from the M1 certificate) | Medium |
| M4-4 | Doctor HPR id on our doctors | `Doctor` has no HPR id column (not found in the ABDM tables) | Medium |
| M4-5 | Validate `hipId` | Replace the free-text mapping with a verified HFR lookup | High |

The HPR page and the M4 endpoint pages were not read; exact payloads are unverified.

### 6.6 Mobile and patient portal (Step 8)

No patient identity exists anywhere in the app: no patient login, no patient role, no patient API. All current screens are staff-facing.

| ID | Missing | Notes | Priority |
|---|---|---|---|
| P-1 | Patient login (ABHA number/address + OTP) | Reuse M1 login with a patient-scoped session (new auth path, not staff JWT) | High |
| P-2 | ABHA card and QR view | Backend `card()` and `qrCode()` exist; web `abha-result.tsx` has them; mobile `ResultStep.tsx` does not | Medium |
| P-3 | Patient consent screens (approve/deny incoming HIU request) | In ABDM the consent decision happens in the patient's own PHR app, not ours. Build only if we ship our own PHR app | Low / strategic |
| P-4 | Linked health records | Patient reads own care contexts and documents | Medium |
| P-5 | Patient-facing record access | Needs P-1, a patient role, per-document access audit | Medium |
| P-6 | Staff mobile: HIU screens (request, consent status, view records) | Web has them; mobile has none | Medium |
| P-7 | Staff mobile: ABHA card, QR, patient link, Scan and Share | Web only | Medium |

---

## 7. Real sandbox integration requirements (section 6 of the requested outline)

1. NHA sandbox onboarding: `ABDM_CLIENT_ID`, `ABDM_CLIENT_SECRET` (never assume they exist).
2. A registered sandbox facility with an HFR id, an HIP entry and an HIU entry (M4-2).
3. A public HTTPS callback host (G-2) and the bridge URL registered (G-3).
4. `ABDM_DATA_KEY` generated and stored in a secret manager (G-20); `ABDM_MODE=sandbox`; `ABDM_CALLBACK_BASE_URL`.
5. `ABDM_DATA_PUSH_HOSTS` left at the default allow-list (`ndhm.gov.in,abdm.gov.in`) unless NHA says otherwise.
6. A confirmed answer on inbound callback authentication (G-1).
7. SMS provider for the HIP OTP (G-11).
8. Test personas: an Aadhaar test number and mobile supplied by NHA, plus a PHR sandbox account to grant consent.
9. NHA test-case workbook (the M1 workbook is in the skill; M2/M3/M4 test-case pages exist at `/docs/hiecm/v3/resources/test-cases/`; the M2 page says its cases were not yet added).

## 8. API-by-API checklist

Legend: **C** code exists, **S** simulator-verified only, **R** real-sandbox-verified (none are), **U** docs page unverified.

| # | API | Dir | Code | Real |
|---|---|---|---|---|
| 1 | `POST /api/hiecm/gateway/v3/sessions` | out | C S | no |
| 2 | `PATCH /api/hiecm/gateway/v3/bridge/url` | out | **missing** | no |
| 3 | `GET /api/hiecm/gateway/v3/bridge-services` | out | **missing** | no |
| 4 | `GET /abha/api/v3/profile/public/certificate` | out | C S | no |
| 5 | `POST /abha/api/v3/enrollment/request/otp` | out | C S | no |
| 6 | `POST /abha/api/v3/enrollment/enrol/byAadhaar` | out | C S | no |
| 7 | `POST /abha/api/v3/enrollment/auth/byAbdm` | out | C S | no |
| 8 | `GET …/enrollment/enrol/suggestion` | out | C S | no |
| 9 | `POST …/enrollment/enrol/abha-address` | out | C S | no |
| 10 | `GET …/profile/account`, `…/abha-card`, `…/qrCode` | out | C S | no |
| 11 | Login family `…/profile/login/*`, `…/phr/web/login/abha/*` | out | C S | no |
| 12 | `POST …/profile/account/abha/search` | out | C S | no |
| 13 | `POST …/profile/account/request/otp`, `/verify` | out | C S | no |
| 14 | Face: `…/enrol/auth/init`, `…/enrol/capturePID` | out | C S | no |
| 15 | `POST /api/hiecm/patient-share/v3/on-share` | out | C S | no |
| 16 | `POST /api/v3/hip/patient/share` | in | C S | no |
| 17 | `POST /api/hiecm/v3/token/generate-token` | out | C S | no |
| 18 | `POST /api/v3/hip/token/on-generate-token` | in | C S | no |
| 19 | `POST /api/hiecm/hip/v3/link/carecontext` | out | C S | no |
| 20 | `POST /api/v3/link/on_carecontext` | in | C S | no |
| 21 | `POST /api/hiecm/hip/v3/link/context/notify` | out | C S | no |
| 22 | `POST /api/v3/links/context/on-notify` | in | C S | no |
| 23 | `POST /api/v3/hip/patient/care-context/discover` + on-discover | in/out | C S | no |
| 24 | `POST /api/v3/hip/link/care-context/init`, `/confirm` + on-init/on-confirm | in/out | C S | no |
| 25 | `POST /api/v3/consent/request/hip/notify` + `…/hip/on-notify` | in/out | C S | no |
| 26 | `POST /api/v3/hip/health-information/request` + `…/hip/on-request` | in/out | C S | no |
| 27 | Push to HIU `dataPushUrl` | out | C S | no |
| 28 | `POST …/data-flow/v3/health-information/notify` | out | C S | no |
| 29 | `POST …/patients/sms/notify2`, `patients/sms/on-notify` | out/in | C S | no |
| 30 | `POST …/consent/v3/request/init` + `hiu/consent/request/on-init` | out/in | C S | no |
| 31 | `POST …/consent/v3/request/status` + `…/on-status` | out/in | C S U | no |
| 32 | `hiu/consent/request/notify` + `…/hiu/on-notify` | in/out | C S | no |
| 33 | `POST …/consent/v3/fetch` + `hiu/consent/on-fetch` | out/in | C S U | no |
| 34 | `POST …/data-flow/v3/health-information/request` + `hiu/health-information/on-request` | out/in | C S (key format I-1) | no |
| 35 | HIU push receive `/api/v1/hiu/data-push/:token` | in | C S | no |
| 36 | `GET` health-information request status (transfer status) | out | **missing** | no |
| 37 | HFR: deduplicate, basic, additional, detailed, submit, master data | out | **missing** | no |
| 38 | `POST /v1/bridges/MutipleHRPAddUpdateServices` | out | **missing** | no |
| 39 | HPR: auth, register-professional, upload-document, update, fetch | out | **missing** | no |

## 9. Database changes required

No migration was run for this report. Proposed (for approval):

| # | Change | Why |
|---|---|---|
| D-1 | `AbdmFacility`: add `hfrId`, `hfrStatus`, `bridgeRegisteredAt`, `hipLinked`, `hiuLinked`, `bridgeHipName` | M4-2, I-7 |
| D-2 | Add `Doctor.hprId`, `hprStatus` | M4-3/4 |
| D-3 | `AbdmCallback`: add `authResult` (verified/failed/skipped) and `sourceIp` | G-1, audit |
| D-4 | `HiuDataRequest`: add `statusCheckedAt`, `timeoutAt` | M3-10 |
| D-5 | Job or column to purge `HiuRecord` after `dataEraseAt` | M3-12 |
| D-6 | Patient identity tables: `PatientAccount` (ABHA-bound login), sessions, per-document access log | P-1/P-5 |
| D-7 | Key version column or table to support `v2` re-encryption | G-20 |
| D-8 | SMS delivery log (no OTP stored) | G-11 |
| D-9 | Store HI-type/purpose enumeration versions used in each consent request | Audit |

## 10. Frontend changes (web)

- HFR/bridge status and a "Register bridge" action in `/abdm` (admin/platform), with the `bridge-services` result shown (G-3, M4).
- Facility mapping screen: replace free-text `hipId` with a verified lookup (I-7).
- HIU desk: show transfer status and timeout (M3-10), purge date, and the "consent changed while transferring" state.
- Surface callback-auth failures in monitoring (G-1).
- Doctor profile: HPR id (M4-4).

## 11. Mobile application changes

- Port ABHA card, QR, patient linking and Scan and Share (P-7).
- Add HIU request and records screens (P-6).
- Patient app (P-1 to P-5) as a new surface or role, after a product decision.
- Do not keep Aadhaar in persisted state; clear on unmount (G-6).

## 12. Security requirements (consolidated)

G-1, G-2, G-5, G-6, G-7, G-9, G-10, G-11, G-20; plus a WASA by an STQC or CERT-In agency and a Safe to Host certificate before go-live (docs, going-live page). Rate limits on public routes are present (600/min per route); confirm that value with NHA traffic expectations.

## 13. Testing requirements

1. Keep the 406 simulator tests as regression only. Label them "simulator" in CI.
2. Add a contract-test layer fed by **recorded real sandbox responses** (sanitised), replacing hand-written mock payloads.
3. Add callback-auth tests with real token fixtures (G-1).
4. Add an HIU key-format test: our outbound `keyValue` must parse as SPKI, and a Fidelius (Java) decrypt of our page must succeed (extends `fidelius.java.spec.ts`).
5. Run the NHA M1 workbook (functional, with a tester present) and keep the evidence; M2/M3/M4 test cases once published.
6. FHIR: validate each HI type against the NRCeS profiles in CI.
7. Load test the callback endpoints and the transfer job queue.
8. Penetration test and WASA.

## 14. Production onboarding requirements (from the going-live page)

1. Functional testing by an empanelled agency using the published test cases.
2. NHA internal review and demo.
3. Security audit: WASA by STQC/CERT-In, Safe to Host certificate.
4. Exit form with the functional report, Safe to Host certificate, GSTIN certificate, signed undertaking (also by post).
5. Health Tech Committee demo.
6. Production client id and secret sent to the registered email; production gateway `https://apis.abdm.gov.in`, `X-CM-ID: abdm`.
7. Production ABHA host from NHA (G-4), production HFR facility ids, production bridge registration.

No part of this is done. **This platform is not certified for any milestone.**

---

## 15. Prioritised implementation roadmap

| Order | Task | Items | Why now |
|---|---|---|---|
| 1 | **Callback authenticity**: get NHA's answer, implement verification, rewrite the 5 `/^Bearer/` checks into one shared verifier | G-1, D-3 | Public endpoints are open to forgery today; everything else builds on them |
| 2 | **Bridge registration client + admin action + status check** | G-3, M2-1 | Without it no callback ever arrives |
| 3 | ~~Fix HIU `keyValue` to SPKI~~ done 2026-12-11 (Java cross-check still to run); confirm in sandbox | I-1, I-2 | Docs ambiguous, see I-1 |
| 4 | **Sandbox switch dry run**: set credentials, `ABDM_MODE=sandbox`, call `sessions` and `certificate`, record real responses | S-1..S-3, S-7 | First real evidence; sources contract fixtures |
| 5 | **M1 in sandbox** against the NHA workbook | M1-1..M1-9 | Smallest certification slice; the workbook exists |
| 6 | M4 minimum: facility dedupe/register, `MutipleHRPAddUpdateServices`, HFR lookup in the mapping screen | M4-1, M4-2, M4-5, D-1 | Needed for M2/M3 |
| 7 | M2 sandbox run; SMS provider | M2-1..M2-13, G-11 | |
| 8 | M3 sandbox run; transfer status; erase job | M3-1..M3-12, D-4, D-5 | |
| 9 | Key management and secret manager; log-scrub test | G-5, G-6, G-20, D-7 | |
| 10 | Mobile parity and patient surface | P-1..P-7 | After product decision |
| 11 | Docker/nginx, TLS, WASA, exit form | section 14 | |

### Exact next development task

**Task 1: implement inbound callback authentication.**

1. Ask NHA (or read the authentication reference page in full plus the M2 callback pages) how an inbound callback proves it came from the gateway. The pages read in this audit only say "Bearer access token", with no verification procedure.
2. Create one `CallbackAuth` service in `backend/src/abdm/` used by `hip/linking.service.ts`, `hip/user-linking.service.ts`, `hip/data-flow.service.ts`, `hiu/hiu.service.ts`, `scan-share.service.ts` and `hiu.service.ts` `receivePush`, replacing the five duplicated `Bearer` regex checks.
3. If NHA documents a signed token, verify signature, issuer, audience and expiry. If it does not, implement the compensating control NHA agrees to (source allow-list at the proxy plus a per-bridge secret path segment) and write that decision into `docs/abdm/`.
4. Add `authResult` to `AbdmCallback` (needs a migration, which needs your approval).
5. Update tests so the simulator signs its callbacks the same way; add negative tests (forged, expired, wrong audience).

Acceptance: a forged bearer is rejected with 401 and recorded; the simulator and the sandbox both pass; `route-security.spec.ts` stays green.

**Waiting for your approval before any implementation.**
