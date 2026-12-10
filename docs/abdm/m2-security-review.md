# M2 security review

Reviewed 10 December 2026, at the end of step 13, by reading the code and running checks against it. Scope: everything
built for ABDM Milestone 2 (steps 2 to 12) and the parts of the platform it touches. This is a code review by the
people who wrote the code, not an independent test; it has not been penetration tested, and nothing was run against the
ABDM sandbox. Read it with the open items in section 4.

## 1. Result in one table

| | Count |
|---|---|
| Problems found and fixed in this step | 7 |
| Areas checked and found sound | 13 |
| Risks that remain, with what limits them | 11 |

The most important remaining risk is not something we can fix alone: **NHA publishes no key or method to verify that a
callback really comes from ABDM** (section 4.1).

## 2. Found and fixed in this step

Each fix has a test, and each test was shown to fail when the fix is removed.

| # | Problem | Why it mattered | Fix |
|---|---|---|---|
| 1 | The error filter logged the **message** of every unexpected error. | Database and validation errors repeat the values they were given, so a failed save could write a patient's name or clinical text to the log. | Only the error class, a short database code and where it happened are logged (`src/common/safe-error.ts`). The ABDM log writer uses the same helper. |
| 2 | ABDM calls followed HTTP redirects. | A push of records carries our gateway token. A redirect would have sent it, and the request, to a host nobody checked. | Every ABDM call sets `redirect: 'error'`. |
| 3 | A patient's linking OTP could be ground through. | Because the callback cannot be proven to come from ABDM, anyone who can reach its address could start OTP session after session: five guesses each and an SMS to the patient every time. | At most 3 OTP sessions an hour and 10 a day per patient (blind guess below 1 in 20,000 a day), refused with `HIP-OTP-RATE-LIMITED` and no SMS. Session times now come from the injected clock. |
| 4 | API responses could be cached. | They carry patient data. | Every API response sends `Cache-Control: no-store`, `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer` (the API documentation page is excluded). File downloads keep their own stricter headers. |
| 5 | Nothing stopped the repository's test or example values running in production. | A deployment copying `.env.test` or `.env.example` would have used a published encryption key. | In production the server refuses to start with a placeholder JWT secret, the development database password, or the test `ABDM_DATA_KEY` / `FILE_DATA_KEY`. Production without ABDM is still allowed. |
| 6 | Vulnerable server-side packages: `multer` 2.4.0 (denial of service in uploads, high), `body-parser` 2.3.0 (denial of service, high), `cross-spawn` 7.0.6 (the one **critical**). | Reachable from the backend. | Updated within their allowed ranges: multer 2.5.0, body-parser 2.4.0, cross-spawn 7.1.2, platform-express 11.2.12, qs. Lockfile only; no `package.json` changed. The broader `npm audit fix` (225 packages, including Prisma and the whole Expo chain) was tried and **reverted** as too wide for this step. |
| 7 | No test noticed a new public route. | A route added with `@Public()` skips login. | `route-security.spec.ts` lists the 16 public routes and what protects each; adding one fails the test until it is reviewed. |

## 3. Checked and found sound

| Area | What was checked | Evidence |
|---|---|---|
| Who may call what | 167 routes: 134 declare their permission, 16 are public (see below), and the other 17 need a login and check permission or ownership inside the handler (each handler was read). | Script over all controllers; route-security test. |
| The 16 public routes | 4 sign-in routes, 2 health routes, 1 scan-and-share callback, 9 M2 callbacks. Each M2 callback needs a bearer token, `REQUEST-ID`, a recent `TIMESTAMP` and an `X-HIP-ID` we serve, and an answer must reply to a `REQUEST-ID` we sent and not yet handled. A repeat is acknowledged and ignored; anything else is logged and dropped. | `hip-linking`, `user-linking`, `data-flow` e2e tests, including the rejection cases. |
| Hospital and facility separation | Every route that takes an id from the caller looks the record up with the hospital (and facility where it applies); background jobs only follow ids from our own rows. No route without a scope was found. | Read of every by-id lookup in the new code; tenant tests in each step's e2e file; monitoring tests. |
| Consent at the moment of sending | Status, expiry (by the clock as well as by notice), date range, care contexts and HI types are checked when the request arrives **and again before every page**; a revocation is applied before it is answered, and a revoked consent can never become granted again. | `data-flow` e2e: revoke mid-transfer, revoke before grant, expiry by clock; three mutation proofs. |
| Where records may be pushed | HTTPS only, no credentials in the URL, no internal or private addresses, and a host allow-list (default `ndhm.gov.in`, `abdm.gov.in`) because the gateway token travels with the push. No redirects (fix 2). | `consent-rules.spec.ts`, `data-flow` e2e. |
| Encryption of records | Compatible with the NHA reference tool (Fidelius): reproduces its worked example byte for byte; fresh key pair, nonce and IV per page; public keys refused unless on the curve and in the large subgroup; authentication failure on any change. | `fidelius.spec.ts` (7 tests). Not yet cross-checked by decrypting our output with the Java tool. |
| Data at rest | FHIR documents, consent detail and signature, inbound request bodies, link tokens, ABHA numbers and addresses are encrypted (AES-256-GCM, separate derived keys per purpose, the id as authenticated data where a row has one). Files are encrypted on disk under a storage key that cannot be a path. Link-token and OTP values are never returned by any API and never logged. | e2e tests assert the stored text does not contain the plain value. |
| What is logged | Six log statements in the source, none with a message or payload after fix 1. The ABDM log stores operation, status, code and time only. Header **names** of unfamiliar requests are kept, never values. | Grep of all logger and console calls. |
| What is audited | Reads of clinical content (records, FHIR documents, files, admissions, consents) and every change are audited. Audit metadata holds ids, counts, codes and system-written reasons, never clinical text. | Listing of every `metadata:` shape. |
| Secrets in the repository | No credential, key or token literal in source; `.env` files are ignored; the three tracked `.env*` files hold only example or test values (and see fix 5). | Pattern scan of tracked and untracked source. |
| Input handling | Global validation rejects unknown fields; uploads are limited to 10 MB and checked by their bytes; callback bodies are read loosely on purpose but only named fields are used; no raw SQL with interpolated input (the only raw SQL uses tagged templates). | Read of `app.setup.ts` and every `$queryRaw`. |
| Nothing claimed that did not happen | A care context is LINKED only when ABDM confirms. A transfer is TRANSFERRED only when the receiving system accepted every page. Mock ABDM is switched off in production. Consent signatures are shown as "not verified". The monitoring page says it is not certification. | State-machine unit tests; e2e tests; mutation proofs. |
| Background jobs | Payloads carry record ids only, never data; only the error class is kept on failure; handlers are safe to run twice. | Read of the job service and every job. |

## 4. Remaining risks

Listed most serious first. None of these is fixed; each says what limits it today and what would close it.

| # | Risk | What limits it today | What closes it |
|---|---|---|---|
| 1 | **Callbacks cannot be proven to come from ABDM.** NHA publishes no signing key or method. Anyone who can reach the callback address can send requests that pass our checks. | Checks in section 3; OTP limits (fix 3); a consent artefact needs care-context ids that are random UUIDs; records can only be pushed to the allow-listed ABDM hosts and are encrypted to the key in the request. | Ask NHA how to verify the token; until then restrict the callback address at the network edge to ABDM's addresses if NHA publishes them. |
| 2 | **Patient lookup by a forged request.** A forged discovery request with a matching mobile number, name and year of birth returns the patient's name, UHID and visit dates. | Needs those three details; refused when ambiguous or when the patient holds another ABHA address; rate limited per address; nothing clinical is returned. | Same as 1. |
| 3 | **Consent signature not verified.** | Consents are stored and shown as unverified; every other check still applies; records go only to allow-listed hosts. | NHA to say how to verify (plan section 4.4). |
| 4 | **No row-level security.** Hospital separation is enforced by the application on every query, not by the database. A missed condition in future code would expose another hospital's rows. | Every lookup reviewed; separation tests in each step. | Add PostgreSQL row-level security with a per-request hospital setting. Open since M1. |
| 5 | **One data key for several purposes, and no rotation.** ABHA data, FHIR documents, consents, link tokens and inbound bodies derive their keys from `ABDM_DATA_KEY`; files may use a separate `FILE_DATA_KEY`. Losing or changing the key makes them unreadable. Ciphertext carries a version prefix, but there is no re-encryption tool. | Separate derived keys per purpose; the key is required to start ABDM features and the test key is refused in production. | A key-rotation tool and key custody (a managed secret store). Open since M1. |
| 6 | **No retention or erasure.** Superseded FHIR documents, inbound request bodies, consents, transfers and uploaded files are kept indefinitely. A consent's `dataEraseAt` binds the receiver, not us. | Everything sensitive is encrypted; nothing is public. | A retention policy decided with the hospital and legal advice, then a scheduled purge. |
| 7 | **Dependency advisories remain: 43 (12 high, 0 critical).** Runtime-reachable: `zod` (used for configuration and web forms; memory use on oversized arrays), `effect` and `deepmerge-ts` (inside Prisma's tooling). The rest are mobile build tooling (Expo, Metro, `ws`, `node-forge`, `decode-uri-component`) and Prisma's dev tooling (`mysql2`), none of which run on the server. | The vulnerable code is not fed untrusted input at runtime; uploads and callbacks are size limited. | A planned upgrade of Prisma and Expo with its own regression run. `npm audit fix --force` was not run. |
| 8 | **Curve arithmetic is not constant time.** | A fresh key per page, never reused; key pairs are not long lived. | A reviewed library if one with this curve form becomes acceptable. |
| 9 | **Consent frequency is stored but not enforced.** | Each request is still checked against status, dates and care contexts. | NHA to define `permission.frequency` (`repeats` is ambiguous). |
| 10 | **The OTP travels by SMS in clear**, as any SMS does, and **no SMS provider is integrated**. | Short life (10 minutes), hashed at rest, five attempts, session limits. Outside the simulator patient-initiated linking is refused, not faked. | Choose and integrate a provider. |
| 11 | **Checks not yet run:** (the Java reference tool has since been run against our encryption, both directions: see the plan, step 11; the official HL7 validator too: 0 errors, step 7); anything against the ABDM sandbox or a PHR app; an independent penetration test. | Verified against the reference worked example and against the simulator. | See the regression report. |

Smaller points: the backend lint script is still broken (no ESLint configuration, since before M2), so no linter ran;
sign-in tokens and sessions were not re-reviewed in M2 (unchanged since M1); the mobile app has no ABHA or M2 screens, so
it adds no M2 attack surface.

## 5. Rules in the M2 brief

| Rule | Status |
|---|---|
| Only HIP M2; no M3 or M4 | Kept. HIU-side calls (consent request, fetching records) are not built. |
| Do not invent endpoints | Every call is from the NHA pack or its public operation pages. Where a field is not documented we say so (section 4 of the plan and each step's "to confirm in the sandbox" list). No HIP heartbeat was invented. |
| No mock success in production | ABDM features switch off in production with mock mode; the simulator exists only in mock mode. |
| Do not bypass consent | Section 3, "Consent at the moment of sending". |
| No hardcoded credentials | Section 3, "Secrets in the repository"; production refuses shipped test values. |
| Do not mark anything linked without ABDM confirmation | State machine and tests. |
| Regression testing | See the regression report. |
