# ABDM Milestone 3 (HIU): what is built

Status: built and tested against the simulator only (`ABDM_MODE=mock`). Nothing here has run against the ABDM sandbox.
Specification read: the NHA M3 pages on docs.abdm.gov.in (catalogue 2026.09.16). Pages not read are listed under "Open points".

## What it does

A doctor asks for a patient's records held by another provider:

1. **Ask**: pick the patient (needs an ABHA address), purpose, record types, dates. `POST /api/v1/abdm/hiu/consent-requests`.
   The request is stored first, then sent (`/api/hiecm/consent/v3/request/init`).
2. **ABDM answers** on `on-init` with the consent request id. The patient is asked in their ABHA app.
3. **The patient decides**; ABDM calls `consent/request/notify` (GRANTED, DENIED, EXPIRED, REVOKED). We acknowledge on `hiu/on-notify`
   (one entry per artefact) and fetch each artefact with `consent/v3/fetch` (one request can produce one artefact per HIP).
4. **Get records**: `POST /api/v1/abdm/hiu/artefacts/:id/request-data`. We make a one-time Curve25519 key and nonce and send them with a
   push address that has a secret in it (`/api/v1/hiu/data-push/:token`). ABDM answers `on-request` with a transaction id.
5. **The HIP pushes pages** to that address. Each entry is decrypted, its MD5 checked, parsed as a FHIR bundle and stored
   encrypted with our own key. When every page is in, we tell ABDM `RECEIVED` (`health-information/notify`) and drop our private key.
6. **Read**: `GET /api/v1/abdm/hiu/data-requests/:id/records/:recordId` (audited every time).

Web: **Records from others** (`/abdm/records`). Permissions: `abdm:hiu:request` and `abdm:hiu:read`, DOCTOR only (records are clinical content).

## Where the code is

| Part | File |
|---|---|
| Rules (pure, unit tested) | `backend/src/abdm/hiu/hiu-rules.ts` |
| Service | `backend/src/abdm/hiu/hiu.service.ts` |
| Staff API / callbacks / data push | `hiu.controller.ts`, `hiu-callback.controller.ts` |
| Tables (migration `20261219090000_hiu_consent_flow`) | `HiuConsentRequest`, `HiuConsentArtefact`, `HiuDataRequest`, `HiuRecord` |
| Simulator (patient decides by ABHA address prefix) | `backend/src/abdm/client/mock-transport.ts` |
| Tests | `test/hiu-m3.e2e-spec.ts`, `src/abdm/hiu/hiu-rules.spec.ts` |
| Web | `frontend/src/features/abdm/hiu.tsx` |

Simulator: an address starting `deny` is denied, `expire` expires, `pending` waits, `two` grants two artefacts, anything else grants.

## Rules that protect the patient

- A callback is stored once by REQUEST-ID. A request moves forward only: a revoked, denied or expired consent never becomes granted again.
- The artefact is accepted only if it names us as the HIU, the patient we asked about, and no record type we did not ask for.
- Dates must lie inside what the patient agreed to, and the consent must be unexpired and not revoked. This is checked when records are requested and again before each pushed page is stored.
- The push address carries a secret; a page must also name the right transaction. A page that fails decryption, its checksum, or is not a FHIR bundle ends the transfer and nothing is stored.
- The consent signature is stored but shown as **unverified**: NHA publishes no way to verify it.

## Open points (not confirmed against the sandbox)

1. `dhPublicKey.keyValue`: ABDM's own pages contradict themselves. The schema text (M2 page 09 `hiRequest.keyMaterial.dhPublicKey.keyValue`, and the M3 health-information request page) says "Base64 encoded, in X.509 SubjectPublicKeyInfo form"; the curl example on page 09 is a 65-byte raw point (`BFN7…`, first byte 0x04, a valid point on Fidelius's curve). The HIU request now sends **X.509 SubjectPublicKeyInfo**, following the written schema; the Fidelius reference tool and `fidelius.decodePublicKey` accept both forms, so a Fidelius-based HIP reads either. The HIP push (M2 page 10) has no description of `keyValue`, only "in the same shape as the requester's keyMaterial", so it keeps the raw point. **Unresolved until a real sandbox exchange: if a HIP rejects the X.509 form, switch the HIU request back to the raw point (one line, `hiu.service.ts`).**
2. `hiRequest.nonce`: documented as optional but described as required; we always send it (32 random bytes, base64).
3. The HIP's push body (`pageNumber`, `pageCount`, `entries[]`, `keyMaterial`) was not found as an API page; we follow the M2 transfer shape our own HIP side sends. Without `pageCount` a push is treated as one page.
4. `sessionStatus` FAILED and `hiStatus` ERRORED for a failed transfer are used as the page describes them for the HIU; confirm in the sandbox.
5. The HIU id is taken from the facility's `AbdmFacility.hipId` (a hospital normally has one HFR id for both roles).
6. Callback authentication has the same three checks as M1/M2 (bearer present, REQUEST-ID, recent TIMESTAMP, a facility we serve). NHA publishes no key to verify the gateway token.
7. Needs a public HTTPS `ABDM_CALLBACK_BASE_URL` and the bridge URL registered with ABDM before real callbacks or pushes arrive.
8. Not built: the mandatory-for-private HI types beyond what the HIP sends (HIU_FLOW_107 to 114 are about the content of each type), fetching the status of a transfer with `GET .../request/status/{transaction-id}`, and the 20-minute transfer timeout.
