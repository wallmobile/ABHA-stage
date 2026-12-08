import { Controller, ForbiddenException, Get } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser, type AuthUser } from '../common/auth.types';
import type { Env } from '../config/env';
import { PERMISSIONS } from '../common/permissions';
import { PrismaService } from '../prisma/prisma.service';

@ApiTags('abdm')
@ApiBearerAuth()
@Controller({ path: 'abdm', version: '1' })
export class AbdmController {
  constructor(
    private readonly config: ConfigService<Env, true>,
    private readonly prisma: PrismaService,
  ) {}

  /**
   * Reports what is configured and observed, nothing more. "Connected" means a real (non-mock) call to ABDM
   * succeeded in the last 24 hours. Certification is never claimed.
   * Credentials are never returned, only whether they are present.
   */
  @Get('status')
  async status(@CurrentUser() user: AuthUser) {
    const allowed =
      user.permissions.includes(PERMISSIONS.ABDM_STATUS_READ) || user.permissions.includes(PERMISSIONS.TENANT_READ);
    if (!allowed) throw new ForbiddenException('Insufficient permissions');

    const mode = this.config.get('ABDM_MODE', { infer: true });
    const credentialsConfigured = !!(this.config.get('ABDM_CLIENT_ID', { infer: true }) && this.config.get('ABDM_CLIENT_SECRET', { infer: true }));
    const lastSuccess = await this.prisma.abdmLog.findFirst({
      where: { direction: 'OUT', environment: mode, errorCode: null },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    });
    const connected = mode !== 'mock' && !!lastSuccess && Date.now() - lastSuccess.createdAt.getTime() < 86_400_000;
    return {
      mode,
      adapterImplemented: true,
      connected,
      lastSuccessfulCallAt: mode === 'mock' ? null : (lastSuccess?.createdAt ?? null),
      certified: false,
      credentialsConfigured,
      callbackConfigured: !!this.config.get('ABDM_CALLBACK_BASE_URL', { infer: true }),
      message:
        mode === 'mock'
          ? 'Mock mode: no request leaves this server and no data is exchanged with ABDM.'
          : connected
            ? `${mode} mode: ABDM has answered recently. This is not certification.`
            : `${mode} mode: no successful call to ABDM in the last 24 hours.`,
    };
  }
}
