import { ConflictException, Injectable, UnprocessableEntityException } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import type { AuthUser, RequestMeta } from '../common/auth.types';
import { safeErrorSummary } from '../common/safe-error';
import { AbdmClient, type CallContext } from './client/abdm-client';
import { AbdmException } from './client/errors';
import { checkCallbackUrl, sameCallbackUrl } from './bridge-rules';
import { AbdmSettings } from './settings';

type Check = { ok: boolean; status?: number; errorCode?: string; latencyMs: number; algorithm?: string };

/** Everything here talks to the real gateway. None of it runs in mock mode, so a simulated answer is never shown as proof. */
@Injectable()
export class BridgeService {
  constructor(
    private readonly settings: AbdmSettings,
    private readonly client: AbdmClient,
    private readonly audit: AuditService,
  ) {}

  private requireRealMode(what: string) {
    if (this.settings.mode === 'mock') {
      throw new ConflictException({ message: `${what} is not available in mock mode: nothing would reach ABDM, so a result would prove nothing.`, code: 'ABDM_MOCK_MODE' });
    }
    this.settings.assertEnabled();
  }

  /** The address that would be registered, or why it cannot be. */
  private callbackUrl() {
    const check = checkCallbackUrl(this.settings.callbackBaseUrl);
    if (!check.ok) throw new UnprocessableEntityException({ message: check.reason, code: 'ABDM_CALLBACK_URL_INVALID' });
    return check.url;
  }

  /** Sends the one real PATCH. Only called with confirm=true, by the platform administrator. */
  async register(user: AuthUser, confirm: boolean, meta: RequestMeta) {
    this.requireRealMode('Bridge registration');
    const url = this.callbackUrl();
    if (!confirm) {
      throw new UnprocessableEntityException({
        message: `This would register ${url} with ABDM (${this.settings.mode}). Send confirm=true to do it.`,
        code: 'ABDM_BRIDGE_CONFIRM_REQUIRED', wouldRegister: url, mode: this.settings.mode,
      });
    }
    const ctx: CallContext = { correlationId: meta.correlationId };
    await this.audit.record({ action: 'abdm.bridge.register', resourceType: 'Bridge', resourceId: new URL(url).host, userId: user.id, metadata: { mode: this.settings.mode, host: new URL(url).host } }, meta);
    await this.client.setBridgeUrl(ctx, url);
    // 202 means ABDM took the request, not that callbacks now arrive. The status call shows what ABDM holds.
    return { accepted: true, registeredUrl: url, mode: this.settings.mode, note: 'ABDM accepted the request. Check the bridge status to see what it holds; this is not certification.' };
  }

  async status(meta: RequestMeta) {
    this.requireRealMode('Bridge status');
    const res = await this.client.getBridgeServices({ correlationId: meta.correlationId });
    const configured = checkCallbackUrl(this.settings.callbackBaseUrl);
    const bridge = res.bridge ?? null;
    return {
      mode: this.settings.mode,
      registered: !!bridge,
      bridge: bridge && { id: bridge.id ?? null, name: bridge.name ?? null, url: bridge.url ?? null, active: bridge.active ?? null, blocklisted: bridge.blocklisted ?? null },
      matchesConfiguredUrl: bridge && configured.ok ? sameCallbackUrl(bridge.url, configured.url) : null,
      services: (res.services ?? []).map((s) => ({
        id: s.id ?? null, name: s.name ?? null, types: s.types ?? [], active: s.active ?? null,
        endpoints: Object.fromEntries(Object.entries(s.endpoints ?? {}).map(([k, v]) => [k, Array.isArray(v) ? v.length : 0])),
      })),
    };
  }

  // ---- diagnostics ----------------------------------------------------------------------------

  async diagnostics(live: boolean, meta: RequestMeta) {
    if (live) this.requireRealMode('Live diagnostics');
    const s = this.settings;
    const cb = checkCallbackUrl(s.callbackBaseUrl);
    const real = s.mode !== 'mock';
    // Outside mock mode the environment check refuses to start without both, and the defaults only exist in mock mode.
    const clientIdPresent = real && !!s.clientId;
    const clientSecretPresent = real && !!s.clientSecret;
    const dataKeyValid = s.dataKey?.length === 32;
    const host = (u: string) => { try { return new URL(u).host; } catch { return null; } };
    const checks = [
      { code: 'MODE', ok: real, message: real ? `Mode is ${s.mode}.` : 'Mock mode: nothing leaves this server, so nothing here proves ABDM connectivity.' },
      { code: 'CREDENTIALS', ok: clientIdPresent && clientSecretPresent, message: clientIdPresent && clientSecretPresent ? 'Client id and secret are set.' : 'ABDM_CLIENT_ID and ABDM_CLIENT_SECRET are not both set.' },
      { code: 'DATA_KEY', ok: !!dataKeyValid, message: dataKeyValid ? 'ABDM_DATA_KEY is set and is 32 bytes.' : 'ABDM_DATA_KEY is missing or not 32 bytes (base64).' },
      { code: 'ABHA_HOST', ok: !!s.abhaUrl, message: s.abhaUrl ? 'The ABHA host is set.' : 'ABDM_ABHA_URL is not set (the production ABHA host is not published and must be configured).' },
      { code: 'CALLBACK_URL', ok: cb.ok && real, message: cb.ok ? (real ? 'The callback address is a public HTTPS address.' : 'The callback address is a placeholder in mock mode.') : cb.reason },
    ];
    return {
      generatedAt: new Date().toISOString(),
      mode: s.mode,
      certified: false,
      enabled: !s.disabledReason,
      disabledReason: s.disabledReason ?? null,
      config: {
        clientIdPresent, clientSecretPresent, dataKeyPresent: !!s.dataKey, dataKeyValid: !!dataKeyValid,
        gatewayHost: host(s.gatewayUrl), abhaHost: host(s.abhaUrl), cmId: s.cmId,
        callbackConfigured: real && !!s.callbackBaseUrl, callbackUrlValid: cb.ok, callbackHost: cb.ok ? host(cb.url) : null,
        dataPushHostCount: s.dataPushHosts?.length ?? null,
      },
      checks,
      /** Settings only. Whether ABDM accepts them is shown by the live checks, never assumed. */
      configurationComplete: real && checks.every((c) => c.ok) && !s.disabledReason,
      live: live ? await this.liveChecks(meta) : null,
    };
  }

  /** Two real calls, each reported as status and time only. Tokens and certificates are dropped inside the client. */
  private async liveChecks(meta: RequestMeta) {
    const ctx: CallContext = { correlationId: meta.correlationId };
    const timed = async (run: () => Promise<{ algorithm?: string } | void>): Promise<Check> => {
      const t = Date.now();
      try {
        const r = await run();
        return { ok: true, latencyMs: Date.now() - t, ...(r && r.algorithm ? { algorithm: r.algorithm } : {}) };
      } catch (e) {
        if (e instanceof AbdmException) return { ok: false, status: e.upstreamStatus, errorCode: e.abdmCode ?? e.kind, latencyMs: Date.now() - t };
        return { ok: false, errorCode: safeErrorSummary(e).slice(0, 80), latencyMs: Date.now() - t };
      }
    };
    const gatewaySession = await timed(() => this.client.checkGateway(ctx));
    // The certificate call is authorised by the session, so it is only worth trying once that works.
    const certificate = gatewaySession.ok ? await timed(() => this.client.checkCertificate(ctx)) : null;
    return { gatewaySession, certificate };
  }
}
