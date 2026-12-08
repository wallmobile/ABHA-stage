# ABDM Milestone 1: Technical Assessment and Implementation Plan

TechOTD Solutions Private Limited. Prepared 8 December 2026. **Status: awaiting approval. No application code has been changed.**

## 0. Summary

- The existing platform is a sound base. **Extend it; do not rewrite or change technologies.**
- ABDM is not implemented. Only a status endpoint and a status page exist, and both correctly report "not connected".
- Several official requirements differ from the brief (section 0.1). These need agreement before design is final.
- Live ABDM work is blocked until TechOTD has sandbox credentials, a public HTTPS callback URL and a facility ID.
- Existing defects (section 10) should be fixed before patient identity data is added.

### 0.1 Where official documentation changes the brief

| # | Brief | What the official documentation says | Proposal |
|---|---|---|---|
| 1 | Use `abdm-docs.dev.eka.care` | That host does not resolve. NHA publishes at `docs.abdm.gov.in`; `sandbox.abdm.gov.in` redirects to `sandbox.nha.gov.in`. | Treat NHA's site as the source of truth. We have not been able to compare it with the Eka copy. |
| 2 | Reception reviews a shared profile, then a token is generated | Answer the share callback with 200 at once. The patient's app waits 30 seconds for the token reply. | Issue the token automatically; reception reviews and merges afterwards. |
| 3 | Callbacks at `/api/abdm/callbacks/:event` | ABDM chooses the path: `<bridgeUrl>/api/v3/hip/patient/share`. | Implement the official path. |
| 4 | "Secure callback verification" | NHA states the keys that verify the callback token signature are not published. | Compensating controls (section 10.2) and a written query to NHA. |
| 5 | `ABDM_FACILITY_ID` environment variable | One bridge and one client secret serve many facilities. Facility ID belongs to each facility. | Store facility IDs in the database. |
| 6 | Each hospital has its own integration settings | A client secret or callback URL in facility settings is called a design error. | Credentials are platform-wide (TechOTD). Facility mapping and counters are per hospital. |
| 7 | `ABDM_PRIVATE_KEY`, `ABDM_PUBLIC_KEY` | The M1 pages read use ABDM's public certificate, fetched from an API. | Do not add these for M1. |
| 8 | "Scan & Share" | NHA's M1 page calls it "Scan and Register". Its APIs are named patient-share. | Same feature. |

## 1. Project analysis

Method: read the backend controllers and auth code, the web and mobile session code, the schema, constraints and design notes. Most UI screens, the test bodies and the generated Android project were not reviewed.

Checks run on 8 December 2026:

| Check | Result |
|---|---|
| Typecheck: backend, web, mobile | Pass |
| Backend unit tests | 17 pass |
| Web tests | 18 pass |
| Mobile tests | 64 pass |
| Backend end-to-end tests (need PostgreSQL) | **Not run** |

Repository state: **not under git**; `.github/workflows`, `infrastructure/docker`, `infrastructure/scripts` and `packages` are empty, so there is no CI or deployment configuration. A leftover `apps/api/.pgdata` folder remains.

## 2. Existing architecture

```
Web admin portal (Next.js) --> /api/bff proxy (httpOnly cookies) --\
                                                                    >-- NestJS REST API /api/v1 --> PostgreSQL (Prisma)
Mobile and Expo web app (tokens in SecureStore) -------------------/
```

- **Tenancy:** shared database, `tenantId` on records, enforced in application code. No row-level security.
- **Hierarchy:** Tenant (hospital organisation) to Facility to assigned users.
- **Auth:** Argon2id passwords; 15-minute JWT; rotating hashed refresh tokens; account lockout; permission matrix in `backend/src/common/permissions.ts`.
- **Integrity:** database constraints and guarded updates for slots, stock, results and money.
- **Audit:** `AuditLog`, written after the business change (not in the same transaction).
- **Not present:** background jobs, outbound HTTP integrations, email or SMS provider, file storage.

## 3. Technology stack

| Layer | In use |
|---|---|
| API | NestJS 11, TypeScript 6, class-validator, zod (environment) |
| Database | PostgreSQL with Prisma 7 |
| Web | Next.js 16, React 19, Tailwind 4, TanStack Query, Recharts |
| Mobile | Expo React Native |
| Tests | Jest, Supertest, Vitest |

All are retained. The only likely additions are a QR rendering library on the web and, if needed, an error-tracking tool.

## 4. Existing functionality

| Area | State |
|---|---|
| Tenants, facilities, users, roles | Working |
| Patient registration, UHID, duplicate warning | Working |
| Doctor schedules, appointments, OPD queue, tokens | Working |
| Encounters, vitals, notes, diagnoses, prescriptions | Working |
| Laboratory, pharmacy, billing | Working, with defects in section 10 |
| Dashboard, reports, audit viewer | Working, with a report totals defect |
| ABDM | Status only |
| ABHA, Scan and Register, consent records | Missing |
| Patient-facing interface and patient login | Missing |
| Password change and reset delivery, MFA | Missing |

**Roles.** Existing: Super Admin, Hospital Admin, Doctor, Receptionist, Nurse, Lab Staff, Pharmacist, Billing Staff. Proposal: keep all; add **Hospital Manager**; treat Lab Staff as "Lab Administrator" unless a separate administrator is needed; defer **Patient** (section 9).

**Reusable parts:** tenant and facility guards, permission decorators, audit service, idempotency handling, pagination, UI table, form, modal, toast and state components, the BFF proxy.

## 5. Proposed architecture

A new `backend/src/abdm/` module inside the existing API, not a separate service.

```
abdm/
  config/        environment, base URLs, mode
  gateway/       HTTP client, session token cache, REQUEST-ID/TIMESTAMP headers
  crypto/        public certificate cache, RSA encryption, field encryption
  abha/          enrolment, login, profile, card
  address/       suggestions, claim, history
  scan-share/    counters, QR, share processing, token reply
  callbacks/     public routes, guard, deduplication
  facility/      HFR ID mapping, bridge linkage status
  jobs/          PostgreSQL-backed outbox and worker
```

Design decisions:

1. **Adapter boundary.** `mock` and `sandbox` implement one interface. Mock is for development and tests, is labelled in the UI, and refuses to start when `NODE_ENV=production`.
2. **Jobs in PostgreSQL** (claim with `FOR UPDATE SKIP LOCKED`). No new infrastructure.
3. **Callbacks** are stored, deduplicated by `REQUEST-ID`, acknowledged, then processed by the worker. The share reply has a 30-second budget, so alert well below it.
4. **Existing code needs care for callbacks:** the global JWT guard, strict validation pipe (rejects unknown fields) and per-IP throttle would all block or reject ABDM traffic. Callback routes get their own rules.
5. **Aadhaar** passes through the backend in memory only: encrypted for ABDM, never stored, logged or audited.
6. **Production is never automatic.** Separate credentials and an explicit setting.

## 6. Database schema proposal

Additive migrations only. Existing tables keep their names.

| Brief's entity | Proposal |
|---|---|
| tenants, hospitals | Existing `Tenant` |
| healthcare_facilities | Existing `Facility` |
| users, roles, permissions, audit_logs | Existing |
| doctors | Existing `User` with Doctor role; add a profile table when HPR IDs are needed |
| patients, appointments | Existing, with changes below |

New tables:

| Table | Key columns and rules |
|---|---|
| `AbdmFacilityLink` | facility, HFR facility ID (unique), HIP name, linkage status |
| `AbdmCounter` | facility, counter ID (1 to 20 alphanumeric), active; unique per facility |
| `PatientAbhaLink` | patient, ABHA number encrypted plus keyed hash, KYC status, verified at; **unique hash per tenant** |
| `PatientAbhaAddress` | link, address, preferred, linked and unlinked dates |
| `AbhaTransaction` | flow type, ABDM `txnId`, status, expiry, resend count; **no OTP or Aadhaar** |
| `ScanShareRequest` | facility, counter, request ID (unique), minimal encrypted profile, match status, patient, expiry |
| `PatientRegistration` | patient, facility, source (manual, ABHA, scan), reviewer |
| `OpdToken` | facility, counter or queue, day, number (unique together), expiry |
| `AbdmRequest` | request ID, correlation ID, type, tenant, facility, status, error code, duration |
| `AbdmCallback` | request ID (unique), event, facility, processing status, attempts |
| `ConsentRecord` | purpose, text version, who agreed, who recorded it, when, withdrawn at |
| `Job` | type, payload reference, run time, attempts, status |

Changes to existing data:

- **Date of birth:** shared profiles may carry only a year of birth. `Patient.dateOfBirth` is required today, so add a precision indicator.
- **Gender:** ABDM sends M, F, O, D, T, U. Keep the received code and agree the mapping to the four local values.
- **OPD token:** today's token is tied to a booked appointment with a doctor and slot. Scan and Register is a counter queue, so it needs `OpdToken`.

Retention periods are not stated on the NHA pages read. They need a legal decision.

## 7. API integration mapping

Sandbox hosts: gateway `https://dev.abdm.gov.in` (header `X-CM-ID: sbx`); ABHA `https://abhasbx.abdm.gov.in/abha/api/v3`. Paths marked † come from page titles or test cases and **must be confirmed against the endpoint page before coding**.

| Our route (proposed, under `/api/v1/abdm`) | ABDM operation |
|---|---|
| (internal) | `POST {gateway}/api/hiecm/gateway/v3/sessions` |
| (internal) | `GET /profile/public/certificate` |
| `POST abha/enrol/init` | `POST /enrollment/request/otp` |
| `POST abha/enrol/verify` | `POST /enrollment/enrol/byAadhaar` †, `POST /enrollment/auth/byAbdm` † |
| `POST abha/verify/init` | `POST /profile/login/request/otp` |
| `POST abha/verify/confirm` | `/profile/login/verify` † then `/profile/login/verify/user` † |
| `GET abha/profile`, `GET abha/card` | `/profile/account` †, `/profile/account/abha-card` † |
| `GET abha-address/suggestions` | `GET /enrollment/enrol/suggestion` |
| `POST abha-address` | `POST /enrollment/enrol/abha-address` |
| `POST patients/:id/abha-link` | Internal only |
| `GET scan-share/config`, `requests` | Internal only |
| Inbound `POST /api/v3/hip/patient/share` | Called by ABDM |
| (worker) | `POST {gateway}/api/hiecm/patient-share/v3/on-share` |

Facts that shape the build:

- **Encryption:** Aadhaar, ABHA number, mobile, email, OTP and password are RSA-encrypted, currently `RSA/ECB/OAEPWithSHA-1AndMGF1Padding`. Read the algorithm from the certificate response.
- **OTP resend:** after 60 seconds, at most twice, then wait 30 minutes.
- **ABHA address:** 8 to 18 characters including the suffix; at most one dot and one underscore, neither at the ends.
- **Counter QR (sandbox):** `https://phrsbx.abdm.gov.in/share-profile?hip-id=<HIP_ID>&counter-id=<COUNTER_ID>`. Confirm the production host at onboarding.
- **Share reply:** acknowledgement with token number and expiry, or an error, never both. The test case states 60-minute token validity; the unit of `expiry` is to be confirmed.
- **Returning patients:** match on name, mobile, gender, ABHA number and ABHA address.
- **Rate limits:** thresholds unpublished; one error code blocks for 24 hours, so never retry blindly.
- **Existing routes** use `/api/v1` and `PATCH`. Keep both instead of the brief's `PUT`.

**Environment variables:** keep `ABDM_MODE` (serves as `ABDM_ENV`), `ABDM_CLIENT_ID`, `ABDM_CLIENT_SECRET`, `ABDM_CALLBACK_BASE_URL`. Add gateway and ABHA base URLs, `X-CM-ID`, and a field-encryption key. Add `ABDM_BRIDGE_ID` only once facility linkage confirms it is needed.

**Not yet read** (read before the relevant phase): Aadhaar enrolment steps 2 to 6, login endpoint bodies, Scan and Register error codes, the bridge linkage endpoint, the consent concept page, and the full test-case list.

## 8. ABDM prerequisites checklist

| Prerequisite | Owner | Status |
|---|---|---|
| Sandbox application at `sbxai.abdm.gov.in` (eligible organisation) | TechOTD | Unknown |
| Committee approval; client ID and secret | NHA | Unknown |
| Public, always-on HTTPS callback URL, registered | TechOTD | Missing |
| Facility HFR ID (a sandbox facility first) | Hospital and TechOTD | Unknown |
| Facility linked to TechOTD's bridge | TechOTD | Missing |
| Test identity for enrolment (NHA does not publish a test Aadhaar) | Ask NHA | Unresolved |
| ABHA test app for scan testing | TechOTD | Unknown |
| Approved Aadhaar enrolment consent text (`abha-enrollment`, version 1.4) | TechOTD | Not obtained |

**For production:** functional testing by an empanelled agency; NHA review and demo; WASA security audit (STQC or CERT-In) giving a Safe to Host certificate; exit form with supporting documents, including GSTIN and signed undertaking; committee demo; production credentials. Sandbox access is not production approval.

### What can start now

| Without ABDM credentials | Needs sandbox credentials | Needs facility onboarding |
|---|---|---|
| Defect fixes, git, CI | Real token and certificate calls | Real counter QR |
| Schema and migrations | ABHA creation and verification | Live share callbacks |
| Facility mapping and counter screens | ABHA address creation | Bridge linkage |
| Mock adapter, jobs, callback handling and deduplication | ABHA card | End-to-end scan testing |
| Consent records, request logs, dashboard | Sandbox test cases | |
| Reception review, matching and token logic, using synthetic payloads | | |

Mock-tested work is **not** verified against ABDM.

## 9. UI and UX plan

Reuse the current design tokens and components. Add screens; replace none.

| User | Screens |
|---|---|
| Super Admin | Integration environment and health, facility mapping across hospitals, request log |
| Hospital Admin and Manager | Facility ID mapping, counters and QR printing, ABDM statistics |
| Receptionist | Incoming shares queue, match or merge, registration with "verify ABHA", "create ABHA" or "continue without ABHA", token display |
| Doctor | ABHA verification badge on the patient and queue |
| Patient | Uses the official ABHA app for scanning. No portal in M1 |

Enrolment is a step-by-step flow with consent first, masked Aadhaar, resend countdown, and clear messages for wrong or expired OTP, timeout and rate limit.

**Decisions needed:** web portal or mobile app first for reception (recommend web); the product name, which currently defaults to "MediCare+".

## 10. Security assessment

### 10.1 Existing defects

Found by reading code; only the date rollover was reproduced.

| Priority | Defect | Where |
|---|---|---|
| High | Parallel token refresh in the web proxy is likely to revoke the session and log users out | `frontend/src/app/api/bff/[...path]/route.ts` |
| High | All web users share one login and refresh rate limit; audit records the proxy's IP | `backend/src/auth/auth.controller.ts` |
| High | Refund list ignores facility assignment | `backend/src/billing/billing.controller.ts` |
| High | Mobile sign-out keeps cached patient data | `mobile-app/src/features/auth/AuthContext.tsx` |
| High | Expiry dates roll over (31 February to 3 March) and "today" is UTC | `backend/src/pharmacy/pharmacy.controller.ts` |
| Medium | Cancelled invoices counted in revenue reports | `backend/src/reports/reports.controller.ts` |
| Medium | Large invoice lines overflow the integer column | `backend/src/billing/billing.controller.ts` |
| Medium | Failed-login counter is not atomic | `backend/src/auth/auth.service.ts` |
| Medium | Dispensing has no idempotency key | `backend/src/pharmacy/pharmacy.controller.ts` |

### 10.2 Needed before handling ABHA data

- Field encryption for ABHA identifiers and shared profiles, with a managed key and rotation plan.
- Password change, forced change of initial passwords, and MFA for administrators.
- PostgreSQL row-level security as a second tenant barrier.
- Log redaction with tests proving no OTP, token or Aadhaar reaches logs.
- Callback controls: require the bearer header, accept only mapped facility IDs, deduplicate request IDs, check timestamps, rate limit, ask NHA about source IP allow-listing and signature keys. **These do not prove a caller is ABDM**, so shared profiles stay "unverified" until reception confirms them.
- Security headers, HSTS and Content-Security-Policy; HTTPS everywhere; secrets in a managed store.
- Backups, restore testing, breach response and retention policy.

**Legal:** the Digital Personal Data Protection Act 2023 and its Rules, the ABDM Health Data Management Policy and Aadhaar rules apply. This comes from general knowledge, not a review done here, including the phased commencement dates. Get legal advice.

ABHA verification is identity only. It never grants access to health records.

## 11. Development milestones

Each phase ends with approval. No durations are given because team size is unknown. NHA onboarding starts immediately and runs in parallel.

| Phase | Work | Done when |
|---|---|---|
| 0 | This assessment; git; CI; run end-to-end tests | Baseline is green |
| 0.5 | Fix section 10.1 | Each fix has a test |
| 1 | Schema, facility mapping, counters, roles, field encryption | Migrations apply to a copy of existing data |
| 2 | Gateway client, tokens, certificate, jobs, mock adapter | Real session call succeeds in sandbox (needs credentials) |
| 3 | ABHA creation and verification | Sandbox test cases pass |
| 4 | ABHA address, patient linking, registration | Duplicate and linking cases pass |
| 5 | Scan and Register | Real scan gives a token within 30 seconds |
| 6 | Dashboard, logs, monitoring | Failures are visible and retryable |
| 7 | Security review and documentation | No open high findings |
| 8 | Full sandbox run and exit preparation | Ready for external testing and audit |

**Testing:** unit tests for crypto, validators and matching; integration tests against recorded sandbox-shaped responses; end-to-end tests with the mock adapter, covering wrong and expired OTP, timeouts, authentication failure, duplicate callbacks and cross-tenant access; synthetic data only.

**Future M2 to M4:** the gateway client, callback pipeline, jobs, facility mapping and consent records are built to be reused. M2 and M3 will also need FHIR mapping and their own encryption, which have not been studied.

## 12. Risks and unresolved dependencies

| Risk | Effect | Action |
|---|---|---|
| Sandbox approval time unknown | Blocks phases 2 to 5 live testing | Apply now |
| No published way to verify callback signatures | Forged registrations possible | Section 10.2; written query to NHA |
| No published test Aadhaar | Enrolment may be untestable; real data must not be assumed | Ask NHA |
| Demographic-authentication cases are listed as mandatory, though described for government programmes | Scope may grow | Ask whether they apply |
| Documentation may change; Eka copy unavailable | Rework | Re-check endpoint pages at the start of each phase |
| Hosting not chosen | No callback URL | Decide now, with India data location in mind |
| Application-only tenant isolation | One coding error could leak data | Row-level security |

### Decisions needed from TechOTD

1. Approve phase 0 and 0.5.
2. Has a sandbox application been submitted? Are credentials or a facility ID held?
3. Accept automatic token issue with review afterwards?
4. Defer the patient portal beyond M1?
5. Where will the platform be hosted?
6. Product name: TechOTD branding or "MediCare+"?

## Sources

All read on 8 December 2026, under `https://docs.abdm.gov.in/docs/hiecm/v3/`: `milestones/m1`, `milestones/m4`, `getting-started/sandbox`, `getting-started/first-fifteen-minutes`, `getting-started/going-live`, `concepts/encryption`, `concepts/gateway`, `concepts/how-it-fits`, `concepts/callback-authenticity`, `reference/authentication`, `use-cases/scan-and-register`, `resources/test-cases/m1`, and the session, certificate, Aadhaar OTP, address suggestion, address claim, share and on-share endpoint pages under `api/`. Also `https://sandbox.nha.gov.in/` and `https://sbxai.abdm.gov.in/`. Pages were read through an automated fetch tool that summarises; confirm exact wording and field names on the live page before coding.
