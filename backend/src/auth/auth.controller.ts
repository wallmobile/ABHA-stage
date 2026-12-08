import { Body, Controller, Get, HttpCode, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser, Meta, Public, type AuthUser, type RequestMeta } from '../common/auth.types';
import { PrismaService } from '../prisma/prisma.service';
import { ForgotPasswordDto, LoginDto, RefreshDto, ResetPasswordDto } from './auth.dto';
import { AuthService } from './auth.service';

// Brute-force protection on top of per-account lockout. Overridable for automated tests.
const SENSITIVE = { default: { limit: Number(process.env.AUTH_RATE_LIMIT ?? 10), ttl: 60_000 } };

@ApiTags('auth')
@Controller({ path: 'auth', version: '1' })
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly prisma: PrismaService,
  ) {}

  @Public()
  @Throttle(SENSITIVE)
  @Post('login')
  @HttpCode(200)
  login(@Body() dto: LoginDto, @Meta() meta: RequestMeta) {
    return this.auth.login(dto, meta);
  }

  @Public()
  @Throttle(SENSITIVE)
  @Post('refresh')
  @HttpCode(200)
  refresh(@Body() dto: RefreshDto, @Meta() meta: RequestMeta) {
    return this.auth.refresh(dto.refreshToken, meta);
  }

  @ApiBearerAuth()
  @Post('logout')
  @HttpCode(204)
  async logout(@CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    await this.auth.logout(user.sessionFamilyId, user.id, user.tenantId, meta);
  }

  @Public()
  @Throttle(SENSITIVE)
  @Post('forgot-password')
  @HttpCode(202)
  async forgot(@Body() dto: ForgotPasswordDto) {
    await this.auth.forgotPassword(dto);
    return { message: 'If the account exists, reset instructions have been sent.' };
  }

  @Public()
  @Throttle(SENSITIVE)
  @Post('reset-password')
  @HttpCode(204)
  async reset(@Body() dto: ResetPasswordDto, @Meta() meta: RequestMeta) {
    await this.auth.resetPassword(dto.token, dto.newPassword, meta);
  }

  @ApiBearerAuth()
  @Get('me')
  async me(@CurrentUser() user: AuthUser) {
    const tenant = user.tenantId
      ? await this.prisma.tenant.findUnique({ where: { id: user.tenantId }, select: { id: true, name: true, code: true } })
      : null;
    // Tenant-wide for hospital admins, otherwise only assigned facilities.
    const facilities = user.tenantId
      ? await this.prisma.facility.findMany({
          where: {
            tenantId: user.tenantId, deletedAt: null, isActive: true,
            ...(user.roles.includes('HOSPITAL_ADMIN') ? {} : { id: { in: user.facilityIds } }),
          },
          select: { id: true, name: true, code: true, timezone: true },
          orderBy: { name: 'asc' },
        })
      : [];
    return { id: user.id, email: user.email, fullName: user.fullName, roles: user.roles, permissions: user.permissions, tenant, facilities };
  }
}
