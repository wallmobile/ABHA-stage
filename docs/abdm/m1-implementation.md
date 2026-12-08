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
