import { Body, Controller, Headers, HttpCode, Post, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Public } from '../common/auth.types';
import { ScanShareService } from './scan-share.service';

/**
 * Called by ABDM at <bridgeUrl>/api/v3/hip/patient/share (path chosen by ABDM, hence version 3).
 * Public because ABDM holds no session with us; checks are in ScanShareService.receive.
 */
@ApiTags('abdm-callbacks')
@Controller({ path: 'hip/patient', version: '3' })
export class CallbackController {
  constructor(private readonly shares: ScanShareService) {}

  @Public()
  // All ABDM traffic arrives from few addresses, so it needs a higher ceiling than a person does.
  @Throttle({ default: { limit: 600, ttl: 60_000 } })
  @Post('share')
  @HttpCode(200)
  async share(
    // Typed loosely on purpose: the global pipe must not reject fields ABDM adds later.
    @Body() body: Record<string, unknown>,
    @Headers('authorization') authorization: string | undefined,
    @Headers('request-id') requestId: string | undefined,
    @Headers('x-hip-id') hipId: string | undefined,
    @Headers('timestamp') timestamp: string | undefined,
    @Req() req: { correlationId?: string },
  ) {
    await this.shares.receive({ authorization, requestId, hipId, timestamp, correlationId: req.correlationId }, body);
    return {};
  }
}
