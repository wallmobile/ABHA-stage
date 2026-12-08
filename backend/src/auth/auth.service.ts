import { randomUUID } from 'node:crypto';
import { Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import type { Env } from '../config/env';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import type { AuthUser, RequestMeta } from '../common/auth.types';
import type { PermissionKey, RoleName } from '../common/permissions';
import { assertStrongPassword, getDummyHash, hashPassword, newOpaqueToken, sha256, verifyPassword } from './password';

export const RESET_TOKEN_DELIVERY = Symbol('RESET_TOKEN_DELIVERY');
/** Delivers a password-reset token to the user out-of-band (email/SMS). Never log the token. */
export interface ResetTokenDelivery {
  send(target: { userId: string; email: string }, token: string): Promise<void>;
}

const MAX_FAILED_LOGINS = 5;
const LOCK_MINUTES = 15;

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly config: ConfigService<Env, true>,
    private readonly audit: AuditService,
    @Inject(RESET_TOKEN_DELIVERY) private readonly delivery: ResetTokenDelivery,
  ) {}

  async login(input: { email: string; password: string; tenantCode?: string; deviceInfo?: string }, meta: RequestMeta) {
    const invalid = new UnauthorizedException('Invalid credentials');
    const email = input.email.trim().toLowerCase();

    let tenantId: string | null = null;
    if (input.tenantCode) {
      const tenant = await this.prisma.tenant.findUnique({ where: { code: input.tenantCode } });
      if (!tenant || tenant.deletedAt) {
        await verifyPassword(await getDummyHash(), input.password).catch(() => false);
        throw invalid;
      }
      tenantId = tenant.id;
    }

    const user = await this.prisma.user.findFirst({ where: { email, tenantId, deletedAt: null } });
    if (!user) {
      await verifyPassword(await getDummyHash(), input.password).catch(() => false);
      await this.audit.record({ action: 'auth.login.failed', resourceType: 'User', tenantId }, meta);
      throw invalid;
    }

    // Claim this attempt before the password is checked, in one atomic statement, so guesses sent in parallel
    // cannot all read the same count: at most MAX_FAILED_LOGINS of them ever reach the password check.
    const now = new Date();
    const lockUntil = new Date(now.getTime() + LOCK_MINUTES * 60_000);
    // Timestamp columns hold UTC without a zone: compare with explicit UTC text, whatever the session time zone.
    const utc = (d: Date) => d.toISOString().replace('Z', '');
    const claimed = await this.prisma.$queryRaw<{ failedLogins: number }[]>`
      UPDATE "User" SET "failedLogins" = "failedLogins" + 1
      WHERE "id" = ${user.id}::uuid AND ("lockedUntil" IS NULL OR "lockedUntil" <= ${utc(now)}::timestamp)
      RETURNING "failedLogins"`;
    const attempt = claimed[0]?.failedLogins;
    if (attempt === undefined || attempt > MAX_FAILED_LOGINS) {
      // Over the limit without a lock in place (a burst outran it): set one, so the account unlocks on its own.
      if (attempt !== undefined) {
        await this.prisma.user.updateMany({
          where: { id: user.id, OR: [{ lockedUntil: null }, { lockedUntil: { lte: now } }] },
          data: { failedLogins: 0, lockedUntil: lockUntil },
        });
      }
      await this.audit.record({ action: 'auth.login.locked', resourceType: 'User', resourceId: user.id, tenantId, userId: user.id }, meta);
      throw invalid;
    }

    const ok = await verifyPassword(user.passwordHash, input.password).catch(() => false);
    if (!ok || !user.isActive) {
      if (attempt >= MAX_FAILED_LOGINS) {
        await this.prisma.user.update({ where: { id: user.id }, data: { failedLogins: 0, lockedUntil: lockUntil } });
      }
      await this.audit.record({ action: 'auth.login.failed', resourceType: 'User', resourceId: user.id, tenantId, userId: user.id }, meta);
      throw invalid;
    }

    // Suspended tenants can't sign in; checked after the password so it can't be used to probe tenants.
    if (tenantId) {
      const t = await this.prisma.tenant.findUnique({ where: { id: tenantId } });
      if (t?.status !== 'ACTIVE') throw invalid;
    }

    await this.prisma.user.update({ where: { id: user.id }, data: { failedLogins: 0, lockedUntil: null, lastLoginAt: new Date() } });
    const tokens = await this.issueSession(user.id, randomUUID(), input.deviceInfo ?? meta.userAgent);
    await this.audit.record({ action: 'auth.login', resourceType: 'User', resourceId: user.id, tenantId, userId: user.id }, meta);
    return tokens;
  }

  async refresh(refreshToken: string, meta: RequestMeta): Promise<TokenPair> {
    const unauthorized = new UnauthorizedException('Invalid refresh token');
    const row = await this.prisma.refreshTokenSession.findUnique({ where: { tokenHash: sha256(refreshToken) } });
    if (!row) throw unauthorized;

    // Presenting an already-rotated or revoked token means it was stolen or replayed: kill the whole family.
    if (row.rotatedAt || row.revokedAt) {
      await this.revokeFamily(row.familyId);
      await this.audit.record({ action: 'auth.refresh.reuse-detected', resourceType: 'Session', resourceId: row.familyId, userId: row.userId }, meta);
      throw unauthorized;
    }
    if (row.expiresAt <= new Date()) throw unauthorized;

    const user = await this.prisma.user.findUnique({ where: { id: row.userId }, include: { tenant: true } });
    if (!user || !user.isActive || user.deletedAt || (user.tenant && user.tenant.status !== 'ACTIVE')) {
      await this.revokeFamily(row.familyId);
      throw unauthorized;
    }

    // Atomic claim: only one concurrent request can rotate this token.
    const claimed = await this.prisma.refreshTokenSession.updateMany({
      where: { id: row.id, rotatedAt: null, revokedAt: null },
      data: { rotatedAt: new Date() },
    });
    if (claimed.count !== 1) {
      await this.revokeFamily(row.familyId);
      throw unauthorized;
    }
    return this.issueSession(user.id, row.familyId, row.deviceInfo ?? undefined);
  }

  async logout(familyId: string, userId: string, tenantId: string | null, meta: RequestMeta) {
    await this.revokeFamily(familyId);
    await this.audit.record({ action: 'auth.logout', resourceType: 'Session', resourceId: familyId, userId, tenantId }, meta);
  }

  async forgotPassword(input: { email: string; tenantCode?: string }) {
    // Always behaves identically to the caller to prevent account enumeration.
    const email = input.email.trim().toLowerCase();
    let tenantId: string | null = null;
    if (input.tenantCode) {
      const t = await this.prisma.tenant.findUnique({ where: { code: input.tenantCode } });
      if (!t) return;
      tenantId = t.id;
    }
    const user = await this.prisma.user.findFirst({ where: { email, tenantId, deletedAt: null, isActive: true } });
    if (!user) return;
    const token = newOpaqueToken();
    const ttl = this.config.get('PASSWORD_RESET_TTL_MINUTES', { infer: true });
    await this.prisma.passwordResetToken.create({
      data: { userId: user.id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + ttl * 60_000) },
    });
    await this.delivery.send({ userId: user.id, email: user.email }, token);
  }

  async resetPassword(token: string, newPassword: string, meta: RequestMeta) {
    assertStrongPassword(newPassword);
    const row = await this.prisma.passwordResetToken.findUnique({ where: { tokenHash: sha256(token) } });
    if (!row || row.usedAt || row.expiresAt <= new Date()) throw new UnauthorizedException('Invalid or expired reset token');
    const claimed = await this.prisma.passwordResetToken.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: new Date() } });
    if (claimed.count !== 1) throw new UnauthorizedException('Invalid or expired reset token');

    const user = await this.prisma.user.update({
      where: { id: row.userId },
      data: { passwordHash: await hashPassword(newPassword), failedLogins: 0, lockedUntil: null },
    });
    await this.prisma.refreshTokenSession.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: new Date() } });
    await this.audit.record({ action: 'auth.password.reset', resourceType: 'User', resourceId: user.id, tenantId: user.tenantId, userId: user.id }, meta);
  }

  /** Validates an access token and rebuilds the principal from current DB state (revocation, roles, tenant status). */
  async authenticate(accessToken: string): Promise<AuthUser> {
    const unauthorized = new UnauthorizedException('Unauthorized');
    let payload: { sub: string; fam: string };
    try {
      payload = await this.jwt.verifyAsync(accessToken);
    } catch {
      throw unauthorized;
    }
    const [user, liveSession] = await Promise.all([
      this.prisma.user.findUnique({
        where: { id: payload.sub },
        include: {
          tenant: true,
          facilities: { select: { facilityId: true } },
          roles: { include: { role: { include: { permissions: { include: { permission: true } } } } } },
        },
      }),
      this.prisma.refreshTokenSession.findFirst({
        where: { familyId: payload.fam, userId: payload.sub, revokedAt: null, expiresAt: { gt: new Date() } },
        select: { id: true },
      }),
    ]);
    if (!user || !liveSession || !user.isActive || user.deletedAt) throw unauthorized;
    if (user.tenant && (user.tenant.status !== 'ACTIVE' || user.tenant.deletedAt)) throw unauthorized;

    const roles = user.roles.map((r) => r.role.name as RoleName);
    const permissions = [...new Set(user.roles.flatMap((r) => r.role.permissions.map((p) => p.permission.key)))] as PermissionKey[];
    return {
      id: user.id,
      tenantId: user.tenantId,
      email: user.email,
      fullName: user.fullName,
      roles,
      permissions,
      facilityIds: user.facilities.map((f) => f.facilityId),
      sessionFamilyId: payload.fam,
    };
  }

  private async issueSession(userId: string, familyId: string, deviceInfo?: string): Promise<TokenPair> {
    const refreshToken = newOpaqueToken();
    const days = this.config.get('REFRESH_TOKEN_TTL_DAYS', { infer: true });
    await this.prisma.refreshTokenSession.create({
      data: {
        userId,
        familyId,
        tokenHash: sha256(refreshToken),
        deviceInfo: deviceInfo?.slice(0, 200),
        expiresAt: new Date(Date.now() + days * 86_400_000),
      },
    });
    const expiresIn = this.config.get('JWT_ACCESS_TTL_SECONDS', { infer: true });
    const accessToken = await this.jwt.signAsync({ sub: userId, fam: familyId }, { expiresIn });
    return { accessToken, refreshToken, expiresIn };
  }

  private async revokeFamily(familyId: string) {
    await this.prisma.refreshTokenSession.updateMany({ where: { familyId, revokedAt: null }, data: { revokedAt: new Date() } });
  }
}
