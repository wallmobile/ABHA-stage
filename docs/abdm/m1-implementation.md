# ABDM Milestone 1: implementation notes

**Status: built and tested against a simulated ABDM only. Nothing has been run against the ABDM sandbox. Not certified.**

Request formats follow the NHA collections and endpoint pages at `docs.abdm.gov.in` (read 8 December 2026).

## Setup

1. Apply the migration: `cd backend && npx prisma migrate deploy` (it also grants the new permissions).
2. Add to `backend/.env`:
   - `ABDM_MODE=mock`
   - `ABDM_DATA_KEY=` 32 random bytes, base64: `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`
3. Restart the API and web app. Back up the key: stored ABHA data cannot be read without it.

Without the key, ABHA features answer "not available" and the rest of the application works as before.

**Simulator values:** OTP `123456` succeeds, `000000` is expired, others are wrong. See `backend/src/abdm/client/mock-transport.ts` for failure triggers. Simulator records are tagged `mock` and shown as simulated. Mock mode is disabled when `NODE_ENV=production`. Use a separate database for mock testing.

**Sandbox:** set `ABDM_MODE=sandbox`, `ABDM_CLIENT_ID`, `ABDM_CLIENT_SECRET`; register a public HTTPS bridge URL; have the facility linked to your bridge; then map its facility ID under *ABDM Integration* (Super Admin) and add counters under *Scan and Share* (Hospital Admin).

## Internal API to ABDM operation

Internal routes are under `/api/v1/abdm`. ABDM paths are under `/abha/api/v3` unless shown.

| Internal | ABDM |
|---|---|
| every call | `POST /api/hiecm/gateway/v3/sessions` (gateway), `GET /profile/public/certificate` |
| `POST enrol/otp`, `enrol/:id/resend` | `POST /enrollment/request/otp` |
| `POST enrol/:id/verify` | `POST /enrollment/enrol/byAadhaar`, then `GET /profile/account` |
| `POST enrol/:id/mobile/otp`, `.../verify` | `POST /enrollment/request/otp`, `POST /enrollment/auth/byAbdm` |
| `GET enrol/:id/address-suggestions` | `GET /enrollment/enrol/suggestion` |
| `POST enrol/:id/address` | `POST /enrollment/enrol/abha-address` |
| `POST address/search` | `POST /phr/web/login/abha/search` |
| `POST verify/otp`, `verify/:id/resend` (ABHA number, address or Aadhaar number) | `POST /profile/login/request/otp` or `/phr/web/login/abha/request/otp` |
| `POST find/search` (mobile number) | `POST /profile/account/abha/search` |
| `POST find/:id/otp` (chosen account) | `POST /profile/login/request/otp` with `loginHint: index` |
| `POST verify/:id/confirm` | `POST /profile/login/verify` or `/phr/web/login/abha/verify`, then the matching profile call |
| `POST sessions/:id/mobile-update/otp`, `.../verify` (change the mobile on the ABHA) | `POST /profile/account/request/otp`, `POST /profile/account/verify` (with the login `X-token`), then `GET /profile/account` |
| `GET sessions/:id/card` | `GET /profile/account/abha-card` or `/phr/web/login/profile/abha/phr-card` |
| `GET sessions/:id` | internal |
| `POST patients/:id/link`, `GET patients/:id` | internal |
| `GET scan-share/config`, `PUT facilities/:id`, `POST counters`, `PUT counters/:id`, `GET logs` | internal |
| `GET scan-share/requests[/:id]`, `POST .../resolve, review, close, retry-ack` | internal |
| inbound `POST /api/v3/hip/patient/share` | called by ABDM |
| background reply | `POST /api/hiecm/patient-share/v3/on-share` (gateway) |

## Behaviour worth knowing

- **Scan and Register** registers new and certain matches automatically, as `SHARE_PATIENT_PROFILE_701` requires. Only uncertain matches wait for one staff choice. Staff review afterwards.
- **Shared profiles are never "verified".** They are marked "shared by patient".
- **Queue token** is a per-counter, per-day number. It is separate from appointment tokens, which need a booked doctor slot.
- **Repeat scan** at the same counter while active keeps the same token.
- **Year-only birth dates** are stored as 1 January with `dobEstimated = true`.
- **Verification** needs ABDM's explicit success and the account that was asked for. Sessions are private to the staff member who started them and can be linked for 30 minutes.

## Background jobs

Scan and Register processing runs through a PostgreSQL job queue (`backend/src/jobs/`): saved with the callback in one transaction, retried with backoff (3 attempts), safe across restarts and several API instances. Payloads hold record ids only. `JOBS_ENABLED=false` stops an instance from running jobs. There is no screen for failed jobs and finished rows are not purged yet.

## Communication mobile (`CRT_ABHA_108`, `109`)

A mobile other than the Aadhaar-linked one must be verified by OTP before the ABHA address, card or patient link are available. Only UIDAI and ABDM hold the full Aadhaar-linked number. NHA's collection says the `mobile` sent to `enrol/byAadhaar` is linked to the ABHA when it is the Aadhaar-linked one, otherwise it needs its own OTP, so the answer is read from ABDM: the Aadhaar OTP message must name a masked mobile ending in the entered digits, and the mobile ABDM put on the new ABHA (enrolment response and account profile) must be the entered one. A full number is compared in full (`exact`); a masked one only by its last digits (`last-digits`). Anything missing or different asks for the OTP. The result is in the audit log. **Confirm in the sandbox whether ABDM returns the linked mobile in full or masked**: if masked, a different number with the same last digits would not be caught. If the OTP cannot be completed, the ABHA already exists at ABDM: verify it later as an existing ABHA.

## Updating the ABHA mobile (`VRFY_ABHA_101`, `201`, `PROF_ABHA_601`)

When the linked hospital record holds a different mobile from the ABHA, staff are offered Yes or No. Yes sends an OTP to the record's mobile and, after it verifies, reads the ABHA profile again; the screen says updated only if the profile now shows that number. Not offered after an ABHA address login (no published call for that token) or once the ABHA login (30 minutes) has expired. PROF_ABHA_601 mentions an OTP or password on the old mobile; the published calls have no such step, so confirm in the sandbox whether ABDM asks for it.

## Stored data

Encrypted (AES-256-GCM): ABHA numbers, ABHA addresses, verified and shared profiles, ABDM user tokens. Matching uses keyed hashes. Aadhaar numbers, OTPs, photos and gateway tokens are not stored. `AbdmLog` holds metadata only. Patient name, phone and address stay unencrypted in `Patient`, as before.

## Not built: required by NHA test cases

None for a private entity, as far as the published test cases show. All are tested against the simulator only.

Mandatory for government entities only, not built: demographic authentication (`CRT_ABHA_301`–`309`). Optional, not built: biometric, face and driving licence enrolment; consent in other languages; ABHA QR reading.

The consent screen uses the private-entity wording (the word "government" removed). A government hospital needs the unmodified text. The consent record is kept on the session and linked to the patient.

## To confirm in the sandbox

- Every request and response against the live service.
- Whether ABHA address search and login take the full address or the part before `@`. We send the full address.
- Unit of `expiry` in the on-share reply (we send seconds, 3600) and the type of `tokenNumber` (string).
- Date format of `dob` in the enrolment response, and units of `expiresIn`.
- Whether the enrolment resend should carry the original `txnId` as implemented.
- The OTP window (10 minutes) and attempt limit (5) are ours; ABDM publishes none.

## Known limitations

- **Callbacks cannot be proven to come from ABDM**: NHA does not publish the verification keys. We check the bearer header, mapped facility ID, counter, timestamp window and duplicate request ID.
- A share that fails all attempts gets no reply; reception sees a failure count and the patient scans again.
- No retention or purge job for sessions, shared profiles or logs. No key rotation procedure.
- Web portal only; the mobile app has no ABHA screens.
- Screens have not been visually or accessibility tested in a browser.

## Check against NHA's M1 skill (10 December 2026)

The `abdm-m1` skill from docs.abdm.gov.in (catalogue 2026.09.16, in `.claude/skills/abdm-m1/`) lists, for a private entity, the mandatory cases CRT_ABHA_101 to 116 (113/114 or 115), VRFY_ABHA_101/201, 102/202, 301 to 308, 401 to 405, TAGGING_UNIQUEPATIENTID_UNIQUEABHANUMBER and SHARE_PATIENT_PROFILE_701/702, with 120 screen requirements. Each was compared with the code, the tests and the browser checks. Two gaps were found and fixed:

- **CRT_ABHA_112:** an ABHA address already in use now gives the message "ABHA address already exists." with two choices, "Proceed with the existing ABHA address" and "Create a new ABHA address" (before: a plain error message). ABDM publishes no code for this refusal, so it is recognised by its wording (to confirm in the sandbox). The API answers 409 `ABHA_ADDRESS_EXISTS`.
- **CRT_ABHA_114 and VRFY_ABHA_101/201:** an ABHA that is not KYC verified no longer gets a "Download ABHA card" button; the screen says the card needs KYC verified details.

Not covered, by choice: CRT_ABHA_103 (consent in another language; optional) and the optional functionalities 8 to 15 other than update mobile (done), 16 and 17 (government only). The skill's own test run (`abdm_report.py`, the workbook, the sandbox calls) needs NHA's workbook and sandbox credentials and has not been run.

## Create ABHA by Aadhaar OTP, CRT_ABHA_101 to 116, checked again (10 December 2026)

Each case was compared with the code and the tests once more. What changed:

| Case | Change |
|---|---|
| 101 | The seven ABDM endpoints of this journey are listed once, in `backend/src/abdm/api/abha-create.api.ts`; `AbdmClient` takes its paths from there. The browser calls for it are in `frontend/src/api/abha-create.ts` (`abhaCreateApi`), used by the ABHA desk. |
| 102 | ABDM's "Terms and Conditions" text is shown word for word, with its own "I agree" (`termsAccepted`), before the five declarations and two confirmations. The API refuses enrolment (OTP and face) without it, and stores it in the session's consent record with who confirmed and when. |
| 104 | One Aadhaar rule per side (`backend/src/abdm/aadhaar.ts`, `frontend/src/lib/aadhaar.ts`). "Aadhaar Number is not valid" shows while typing (short, long, letters, symbols); the send button stays disabled; `abhaCreateApi` refuses before any request. The number is masked; once valid the screen shows `XXXX XXXX 1234`. |
| 107 | `ABDM-1204` is always read as a wrong OTP, so the transaction is kept for a retry, whatever the message says. |
| 112 | The five rules are printed beside the field in the case's words, each green or red (`frontend/src/features/abha/address-rules.ts`). A suggestion returned with its `@suffix` is taken without it. No suggestions is said on screen. "Proceed with the existing ABHA address" names that address. |
| 114 | "View ABHA card" shows the card as ABDM returned it (image or PDF), with a download of that same copy. |
| 116 | One matching rule for every registration path (`backend/src/patients/matching.ts`): two of name, date of birth and mobile agree, and a known gender does not differ. UNDISCLOSED narrows nothing. Mobiles compare on their last 10 digits, so the registration duplicate check now also catches `+91` and bare forms of one number. Used by the ABHA result, patient registration and Scan and Register. |

Still open: CRT_ABHA_103 needs the facility's approved translation (not machine translated). CRT_ABHA_115 is optional for a private entity. The consent text is the private entity version ("government" removed); a government hospital must show the unmodified text. A profile with a birth year only matches on name and mobile. The "already exists" wording for CRT_ABHA_112 and every case above still need a run against the ABDM sandbox.

## Create ABHA by face authentication, CRT_ABHA_101_FA to 117_FA (10 December 2026)

Optional group. The route existed; checked against the skill's screen requirements, these changed:

| Case | Change |
|---|---|
| 101_FA | Face init and capturePID are listed with the other creation endpoints in `backend/src/abdm/api/abha-create.api.ts` (`ABHA_CREATE_FACE_FLOW`); the browser calls are `abhaCreateApi.startWithFace`, `faceStatus`, `completeFace`. |
| 102_FA | `POST enrol/face` now takes the Aadhaar number and refuses an invalid or blank one with "Aadhaar Number is not valid" before the init call, so no QR code is made. The number is not sent to init and not stored. The screen's button is no longer disabled for an invalid number, so a blank field shows the message on click. |
| 103_FA | The terms and conditions (`termsAccepted`) are required here too, as in the OTP route. |
| 105_FA to 107_FA | The QR code is shown with numbered steps: ABHA app logged out, the scanner icon at the top left of the landing page, and the Play Store or App Store when the ABHA Face RD app is missing. |
| 109_FA | A failed face authentication shows the PID error code and the message as ABDM returned them (`errorCode` on `GET enrol/:id/face/status`). ABDM's published example has no code field, so it is read from `pidErrorCode`, `errorCode`, `code` or `error.code`, else from the message (to confirm in the sandbox). "Generate a new QR code" starts a new transaction on the same consent and Aadhaar number. The same button appears when the status call itself fails (for example `ABDM-1017`, transaction expired) and when ABDM refuses the creation after a complete face authentication. |

Unchanged and already met: 108_FA (moves on only at `COMPLETE`), 110_FA to 112_FA (the communication mobile is always verified by OTP in this route, with the same resend rules), 113_FA to 117_FA (the address step, profile, card view and download, and returning patient matching are shared with the OTP route). 104_FA needs an approved translation, as CRT_ABHA_103. 106_FA and 107_FA happen in the ABHA app; they need a person, a phone and the sandbox.

## Added from NHA's M1 sequence diagrams (10 December 2026)

| Flow | What was added | Basis |
|---|---|---|
| Login by mobile number | `MOBILE_NUMBER_OTP`: OTP to the mobile (`login/request/otp`, scope `abha-login, mobile-verify`, hint `mobile`), `login/verify` returns a short-lived T-token and the ABHAs on the mobile, the person picks one (`POST verify/:id/select`), and `login/verify/user` exchanges the T-token for that ABHA's X-token. Other people's details are not kept. | M1 page "Login via mobile number" |
| T-token exchange for the other mobile routes | A verification without a `refreshToken` carries a transfer token and is exchanged for the chosen ABHA. If ABDM refuses the exchange as not needed, the token is used as it is. Aadhaar routes are not exchanged. | NHA M1 skill, foundations: read the token, not the account count |
| ABHA QR code | `GET profile/account/qrCode`, shown as returned (not for an ABHA address login). | M1 profile page |
| Creation by face authentication | `enrol/auth/init` (scope `abha-enrol, face-auth`), QR code `https://<PHR>/face-auth?txnId=<txnId>` (sandbox phrsbx.abdm.gov.in, production phr.abdm.gov.in; `ABDM_PHR_URL` overrides), poll `capturePID` (scope `abha-enrol, face-verify`) every 5 seconds for PENDING, VERIFIED, FAILED, COMPLETE, then `byAadhaar` with `face_auth`. The communication mobile is always verified by OTP. The Aadhaar number is held by the screen and sent only at the last call. | M1 face authentication pages and the NHA skill |

To confirm in the sandbox: the body of `verify/user` (the page lists the ABHA number and transaction id both as headers and in its example body: both are sent); what a FAILED status carries (the PID error code and message are not published for the status call); whether the `byAadhaar` face call needs a `BENEFIT_NAME` header; and whether the QR code needs more than the transaction id.

Not built: creation by fingerprint or iris (needs a registered device and its local service), demographic authentication and child ABHA (government only, by NHA approval), driving licence creation.
