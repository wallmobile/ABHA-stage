import { Body, Controller, Headers, HttpCode, Post, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Public } from '../../common/auth.types';
import { HipLinkingService, type CallbackRoute } from './linking.service';
import { DataFlowService, type DataFlowRoute } from './data-flow.service';
import { UserLinkingService, type InboundRoute } from './user-linking.service';

/**
 * HIE-CM callbacks for M2 linking, at <bridge>/api/v3/... (paths fixed by ABDM). Public because ABDM holds no
 * session with us; every check is in HipLinkingService.receive. 202 acknowledges receipt.
 */
@ApiTags('abdm-callbacks')
@Controller({ version: '3' })
export class HiecmCallbackController {
  constructor(
    private readonly linking: HipLinkingService,
    private readonly users: UserLinkingService,
    private readonly dataFlow: DataFlowService,
  ) {}

  private flow(route: DataFlowRoute, body: unknown, h: Record<string, string | undefined>, correlationId?: string) {
    return this.dataFlow.receive(route, {
      authorization: h.authorization, requestId: h['request-id'], hipId: h['x-hip-id'], timestamp: h.timestamp, correlationId, headerNames: Object.keys(h),
    }, body).then(() => ({}));
  }

  // ---- consent and data requests ----
  // ABDM's pages for these callbacks say the HIP answers 200 OK (the answer to the request itself is sent later, to the gateway).

  @Public() @Throttle({ default: { limit: 600, ttl: 60_000 } }) @Post('consent/request/hip/notify') @HttpCode(200)
  consentNotify(@Body() body: Record<string, unknown>, @Headers() h: Record<string, string | undefined>, @Req() req: { correlationId?: string }) {
    return this.flow('consent/request/hip/notify', body, h, req.correlationId);
  }

  @Public() @Throttle({ default: { limit: 600, ttl: 60_000 } }) @Post('hip/health-information/request') @HttpCode(200)
  healthInformationRequest(@Body() body: Record<string, unknown>, @Headers() h: Record<string, string | undefined>, @Req() req: { correlationId?: string }) {
    return this.flow('hip/health-information/request', body, h, req.correlationId);
  }

  private inbound(route: InboundRoute, body: unknown, h: Record<string, string | undefined>, correlationId?: string) {
    return this.users.receive(route, {
      authorization: h.authorization, requestId: h['request-id'], hipId: h['x-hip-id'], timestamp: h.timestamp, correlationId, headerNames: Object.keys(h),
    }, body).then(() => ({}));
  }

  // ---- requests from ABDM (user-initiated linking): acknowledged at once, answered from the queue ----

  @Public() @Throttle({ default: { limit: 600, ttl: 60_000 } }) @Post('hip/patient/care-context/discover') @HttpCode(202)
  discover(@Body() body: Record<string, unknown>, @Headers() h: Record<string, string | undefined>, @Req() req: { correlationId?: string }) {
    return this.inbound('hip/patient/care-context/discover', body, h, req.correlationId);
  }

  @Public() @Throttle({ default: { limit: 600, ttl: 60_000 } }) @Post('hip/link/care-context/init') @HttpCode(202)
  linkInit(@Body() body: Record<string, unknown>, @Headers() h: Record<string, string | undefined>, @Req() req: { correlationId?: string }) {
    return this.inbound('hip/link/care-context/init', body, h, req.correlationId);
  }

  @Public() @Throttle({ default: { limit: 600, ttl: 60_000 } }) @Post('hip/link/care-context/confirm') @HttpCode(202)
  linkConfirm(@Body() body: Record<string, unknown>, @Headers() h: Record<string, string | undefined>, @Req() req: { correlationId?: string }) {
    return this.inbound('hip/link/care-context/confirm', body, h, req.correlationId);
  }

  // ---- callbacks answering our calls (HIP-initiated linking) ----

  private handle(route: CallbackRoute, body: unknown, h: Record<string, string | undefined>, correlationId?: string) {
    return this.linking.receive(route, { authorization: h.authorization, requestId: h['request-id'], hipId: h['x-hip-id'], timestamp: h.timestamp, correlationId }, body).then(() => ({}));
  }

  @Public() @Throttle({ default: { limit: 600, ttl: 60_000 } }) @Post('hip/token/on-generate-token') @HttpCode(200)
  onToken(@Body() body: Record<string, unknown>, @Headers() h: Record<string, string | undefined>, @Req() req: { correlationId?: string }) {
    return this.handle('hip/token/on-generate-token', body, h, req.correlationId);
  }

  @Public() @Throttle({ default: { limit: 600, ttl: 60_000 } }) @Post('link/on_carecontext') @HttpCode(202)
  onLinked(@Body() body: Record<string, unknown>, @Headers() h: Record<string, string | undefined>, @Req() req: { correlationId?: string }) {
    return this.handle('link/on_carecontext', body, h, req.correlationId);
  }

  @Public() @Throttle({ default: { limit: 600, ttl: 60_000 } }) @Post('links/context/on-notify') @HttpCode(202)
  onNotified(@Body() body: Record<string, unknown>, @Headers() h: Record<string, string | undefined>, @Req() req: { correlationId?: string }) {
    return this.handle('links/context/on-notify', body, h, req.correlationId);
  }

  @Public() @Throttle({ default: { limit: 600, ttl: 60_000 } }) @Post('patients/sms/on-notify') @HttpCode(202)
  onSms(@Body() body: Record<string, unknown>, @Headers() h: Record<string, string | undefined>, @Req() req: { correlationId?: string }) {
    return this.handle('patients/sms/on-notify', body, h, req.correlationId);
  }
}
