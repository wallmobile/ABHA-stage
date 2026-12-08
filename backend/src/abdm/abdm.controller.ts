import { Controller, ForbiddenException, Get } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser, type AuthUser } from '../common/auth.types';
import type { Env } from '../config/env';
import { PERMISSIONS } from '../common/permissions';

@ApiTags('abdm')
@ApiBearerAuth()
@Controller({ path: 'abdm', version: '1' })
export class AbdmController {
  constructor(private readonly config: ConfigService<Env, true>) {}

  /**
   * Reports what is actually configured, nothing more. No ABDM adapter exists yet, so in every mode the
   * integration is "not connected"; the response never claims certification or a live connection.
   * Credentials are never returned, only whether they are present.
   */
  @Get('status')
  status(@CurrentUser() user: AuthUser) {
    const allowed =
      user.permissions.includes(PERMISSIONS.ABDM_STATUS_READ) || user.permissions.includes(PERMISSIONS.TENANT_READ);
    if (!allowed) throw new ForbiddenException('Insufficient permissions');

    const mode = this.config.get('ABDM_MODE', { infer: true });
    const credentialsConfigured = !!(this.config.get('ABDM_CLIENT_ID', { infer: true }) && this.config.get('ABDM_CLIENT_SECRET', { infer: true }));
    return {
      mode,
      adapterImplemented: false,
      connected: false,
      certified: false,
      credentialsConfigured,
      callbackConfigured: !!this.config.get('ABDM_CALLBACK_BASE_URL', { infer: true }),
      message:
        mode === 'mock'
          ? 'Mock mode: no request leaves this server and no data is exchanged with ABDM.'
          : `ABDM_MODE=${mode} is set but the ${mode} adapter is not implemented yet, so nothing is connected.`,
    };
  }
}
