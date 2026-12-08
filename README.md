# Hospital Platform (ABDM-ready HMS)

Multi-tenant Hospital Management System: NestJS API + PostgreSQL (Prisma) + Expo React Native mobile app,
with a dedicated ABDM integration layer (mock mode only for now).

## Status: Phase 4 (Clinical, laboratory, pharmacy, billing) complete

| Area | State |
| --- | --- |
| Backend | Encounters from checked-in visits, vitals (void), notes/diagnoses with amendment history, prescriptions, completion; lab orders with four-eyes approval and versioned results; medicine catalogue, batch/expiry stock, FEFO dispensing, adjustments, ledger, low stock; invoices, idempotent payments, receipts, four-eyes refunds |
| Database | + 18 clinical/pharmacy/billing tables; CHECK and partial-unique constraints for stock, results and money |
| Mobile | Consultation workspace (vitals, notes, diagnoses, prescriptions, lab orders, complete), lab worklist, pharmacy queue + dispensing, billing list/new/detail with payments, receipts and refunds |
| Frontend (admin portal) | Next.js admin panel: dashboard, hospitals, facilities, users, patients, appointments, laboratory, pharmacy, billing, clinical history, audit logs, settings. ABDM and Reports are honest "not available" pages (no backend API yet) |
| ABDM Milestone 1 | ABHA creation and verification, address, linking, Scan and Register: built and tested **against a simulator only**. See `docs/abdm/m1-implementation.md` |
| ABDM M2/M3, FHIR mapping, worker/background jobs | **Not started** |
| ABDM credentials / certification | **Not obtained; nothing has been run against the real ABDM; not certified** |

Verified: backend 99 tests (7 suites) against real PostgreSQL; mobile 46 tests; backend/mobile typecheck;
backend build; Android bundle export. Design notes: `docs/architecture/clinical-pharmacy-billing.md`.

## Folder layout

```
backend/      NestJS API + Prisma + PostgreSQL
mobile-app/   Expo React Native app
frontend/     Next.js admin web portal (App Router, Tailwind, TanStack Query)
packages/     shared packages (future)
docs/ infrastructure/
```

## Prerequisites

Node 20+ (developed on Node 24), npm 11. No Docker is required for development; a real PostgreSQL 15+ works too.

## Setup

```bash
npm install
cp .env.example backend/.env        # then edit values (JWT_ACCESS_SECRET >= 32 chars)
npm run db:dev -w @hms/backend           # embedded PostgreSQL on port 54329 (dev/test only), keep running
cd backend && npx prisma migrate dev && npx prisma generate
npm run backend:dev                      # http://localhost:3000/api/docs
```

Admin portal (needs the API running; copy `frontend/.env.example` to `frontend/.env.local`):

```bash
npm run frontend:dev        # http://localhost:3001
npm run frontend:test       # vitest
npm run frontend:build      # production build
```

Mobile (`EXPO_PUBLIC_API_URL` defaults to `http://10.0.2.2:3000`, the Android emulator's host alias):

```bash
cd mobile-app && npx expo start --android
```

## Quality commands

```bash
npm run typecheck           # all workspaces
npm run backend:test            # unit + e2e (needs DATABASE_URL and JWT_ACCESS_SECRET in env, DB running)
npm test -w @hms/mobile-app
```

## Toolchain notes

- NestJS 12 is ESM-only, so Nest 11 (CommonJS) is used. Prisma 7.10 is used because 8.x is still RC.
- TypeScript 6: API tsconfig sets explicit `types`/`rootDir` and `ignoreDeprecations: "6.0"` for `moduleResolution: node10` (CommonJS; revisit before TS 7).
- npm 11 gates dependency install scripts: approve with `npm install-scripts approve <pkg>`.
- `embedded-postgres` is beta software and used for local development only.
- Port 5432 was not bindable in the dev environment, hence 54329.

## Next (Phase 5)

ABDM: verify the official specifications and sandbox onboarding first; then a mock adapter (clearly labelled),
FHIR mapping and validation tests, consent and callback handling with replay protection, a durable job worker,
and the ABDM Center screens. Nothing is implemented against the real ABDM until credentials and specs are verified.
Outstanding earlier: password-reset delivery, MFA/OTP, admin-portal operational views, RLS.
