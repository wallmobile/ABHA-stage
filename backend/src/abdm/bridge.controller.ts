import { Body, Controller, ForbiddenException, Get, HttpCode, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { IsBoolean, IsOptional } from 'class-validator';
import { CurrentUser, Meta, RequirePermissions, type AuthUser, type RequestMeta } from '../common/auth.types';
import { PERMISSIONS } from '../common/permissions';
import { QueryBoolean } from '../common/query-transforms';
import { BridgeService } from './bridge.service';

class RegisterDto {
  /** Registering changes where ABDM sends callbacks, so it is never done by accident. */
  @IsBoolean() confirm: boolean;
}

class DiagnosticsQuery {
  /** Makes two real calls to ABDM (gateway session, certificate). Off unless asked for. */
  @IsOptional() @QueryBoolean() @IsBoolean() live?: boolean;
}

/**
 * Platform administrator only: the bridge and the readiness of the connection are platform settings, not a
 * hospital's. Same permission and same rule as mapping a facility to its HFR id.
 */
@ApiTags('abdm')
@ApiBearerAuth()
@Controller({ path: 'abdm', version: '1' })
export class BridgeController {
  constructor(private readonly bridge: BridgeService) {}

  private platformOnly(user: AuthUser) {
    if (user.tenantId) throw new ForbiddenException('This is managed by the platform');
  }

  @Post('bridge/register')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.ABDM_FACILITY_LINK)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  register(@Body() dto: RegisterDto, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    this.platformOnly(user);
    return this.bridge.register(user, dto.confirm === true, meta);
  }

  @Get('bridge/status')
  @RequirePermissions(PERMISSIONS.ABDM_FACILITY_LINK)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  bridgeStatus(@CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    this.platformOnly(user);
    return this.bridge.status(meta);
  }

  @Get('diagnostics')
  @RequirePermissions(PERMISSIONS.ABDM_FACILITY_LINK)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  diagnostics(@Query() q: DiagnosticsQuery, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    this.platformOnly(user);
    return this.bridge.diagnostics(q.live === true, meta);
  }
}
