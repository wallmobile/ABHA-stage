import { Body, Controller, Headers, HttpCode, Param, Post, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Public } from '../../common/auth.types';
import { HiuService, type HiuRoute } from './hiu.service';

type H = Record<string, string | undefined>;
type Req_ = { correlationId?: string };
const LIMIT = { default: { limit: 600, ttl: 60_000 } };

/**
 * M3 callbacks ABDM sends to our bridge, at <bridge>/api/v3/hiu/... (paths fixed by ABDM). Public because ABDM
 * holds no session with us; every check is in HiuService.receive. ABDM expects 200 OK for each.
 */
@ApiTags('abdm-callbacks')
@Controller({ version: '3' })
export class HiuCallbackController {
  constructor(private readonly hiu: HiuService) {}

  private run(route: HiuRoute, body: unknown, h: H, req: Req_) {
    return this.hiu.receive(route, { authorization: h.authorization, requestId: h['request-id'], hiuId: h['x-hiu-id'], timestamp: h.timestamp, correlationId: req.correlationId }, body).then(() => ({}));
  }

  @Public() @Throttle(LIMIT) @Post('hiu/consent/request/on-init') @HttpCode(200)
  onInit(@Body() b: Record<string, unknown>, @Headers() h: H, @Req() r: Req_) { return this.run('hiu/consent/request/on-init', b, h, r); }

  @Public() @Throttle(LIMIT) @Post('hiu/consent/request/on-status') @HttpCode(200)
  onStatus(@Body() b: Record<string, unknown>, @Headers() h: H, @Req() r: Req_) { return this.run('hiu/consent/request/on-status', b, h, r); }

  @Public() @Throttle(LIMIT) @Post('hiu/consent/request/notify') @HttpCode(200)
  notify(@Body() b: Record<string, unknown>, @Headers() h: H, @Req() r: Req_) { return this.run('hiu/consent/request/notify', b, h, r); }

  @Public() @Throttle(LIMIT) @Post('hiu/consent/on-fetch') @HttpCode(200)
  onFetch(@Body() b: Record<string, unknown>, @Headers() h: H, @Req() r: Req_) { return this.run('hiu/consent/on-fetch', b, h, r); }

  @Public() @Throttle(LIMIT) @Post('hiu/health-information/on-request') @HttpCode(200)
  onRequest(@Body() b: Record<string, unknown>, @Headers() h: H, @Req() r: Req_) { return this.run('hiu/health-information/on-request', b, h, r); }
}

/**
 * Where a HIP posts the encrypted records (the dataPushUrl we gave in the request). The secret in the address
 * is what ties a page to one request. The HIP expects 202 for each page it sends.
 */
@ApiTags('abdm-callbacks')
@Controller({ path: 'hiu/data-push', version: '1' })
export class HiuDataPushController {
  constructor(private readonly hiu: HiuService) {}

  @Public() @Throttle(LIMIT) @Post(':token') @HttpCode(202)
  async push(@Param('token') token: string, @Body() body: Record<string, unknown>, @Headers() h: H, @Req() req: Req_) {
    await this.hiu.receivePush(token, { authorization: h.authorization, correlationId: req.correlationId }, body);
    return {};
  }
}
