# Authentication and authorization (Phase 2)

## Sessions
- Login: `POST /api/v1/auth/login` with `email`, `password`, optional `tenantCode` (omit for platform accounts).
  Email uniqueness is per tenant, so the tenant code is part of the identity.
- Passwords: Argon2id. Minimum 12 characters with upper-case, lower-case and a digit.
- Access token: HS256 JWT, 15 minutes by default, carries only `sub` and the session family id.
- Refresh token: opaque, 48 random bytes, stored only as SHA-256. Rotated on every use.
  Presenting an already-rotated token revokes the whole session family (theft/replay response).
- Every request rebuilds the principal from the database: user active, tenant ACTIVE, session family not
  revoked, current roles and permissions. Logout, deactivation, role change, password reset and tenant
  suspension therefore take effect immediately, not at token expiry.
- Lockout: 5 failed logins lock the account for 15 minutes. Per-IP throttling applies to auth routes.
- Client address: the web portal passes the user's address to the API in `X-Forwarded-For`, and the API believes
  it only from proxies named in `TRUST_PROXY` (default `loopback`, the portal on the same machine). Rate limits and
  audit IPs are therefore per user, not per portal server. In production, put a reverse proxy in front of the
  portal that **overwrites** the header with the client address (nginx: `proxy_set_header X-Forwarded-For
  $remote_addr;`), and set `TRUST_PROXY` to the portal's (and any API-side proxy's) addresses. Never `true`.
  Many users behind one hospital network share a public address, and so share the login limit (`AUTH_RATE_LIMIT`,
  10 a minute by default); raise it if that is too tight.
- Errors never reveal whether an account, tenant or email exists.

## Authorization
- One permission matrix: `backend/src/common/permissions.ts`. Seeded into the database by `prisma/seed.ts`.
- `JwtAuthGuard` and `PermissionsGuard` are global; routes are private unless marked `@Public()`.
- Tenant scope: tenant users are pinned to their own tenant; naming another tenant returns 404.
  Platform users must name the tenant explicitly. Foreign IDs are indistinguishable from missing IDs.
- Privilege escalation controls: `ASSIGNABLE_ROLES` limits which roles each role may grant (nobody can grant
  SUPER_ADMIN via the API), and users cannot change their own role, status or facilities.

## Known gaps (tracked)
- Password-reset tokens are generated and stored but **not delivered**: no email/SMS provider is configured.
  The delivery provider logs only that a reset was requested, never the token.
- MFA/OTP is not implemented.
- No PostgreSQL Row-Level Security yet; isolation is enforced in the application layer and covered by tests.
- Facility-level data scoping is modelled (UserFacilityAssignment) but only enforced once clinical modules exist.
