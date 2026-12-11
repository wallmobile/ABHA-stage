import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env';

export type AbdmMode = 'mock' | 'sandbox' | 'production';

// Hosts as published at docs.abdm.gov.in. NHA's pages give no production ABHA host, so it must be configured.
const DEFAULTS: Record<AbdmMode, { gateway: string; abha?: string; cmId: string; suffix: string; phrShare?: string; phr: string }> = {
  mock: { gateway: 'https://mock.invalid', abha: 'https://mock.invalid', cmId: 'sbx', suffix: 'sbx', phrShare: 'https://phrsbx.abdm.gov.in/share-profile', phr: 'https://phrsbx.abdm.gov.in' },
  sandbox: { gateway: 'https://dev.abdm.gov.in', abha: 'https://abhasbx.abdm.gov.in', cmId: 'sbx', suffix: 'sbx', phrShare: 'https://phrsbx.abdm.gov.in/share-profile', phr: 'https://phrsbx.abdm.gov.in' },
  production: { gateway: 'https://apis.abdm.gov.in', cmId: 'abdm', suffix: 'abdm', phr: 'https://phr.abdm.gov.in' },
};

@Injectable()
export class AbdmSettings {
  readonly mode: AbdmMode;
  readonly gatewayUrl: string;
  readonly abhaUrl: string;
  readonly cmId: string;
  readonly addressSuffix: string;
  readonly phrShareUrl?: string;
  /** Address of the patient health record app (sandbox https://phrsbx.abdm.gov.in, production https://phr.abdm.gov.in). */
  readonly phrUrl: string;
  readonly clientId: string;
  readonly clientSecret: string;
  readonly dataKey?: Buffer;
  /** Public HTTPS address of this server. ABDM calls back here and HIPs push records here. Mock mode uses a placeholder. */
  readonly callbackBaseUrl?: string;
  readonly shareTokenExpirySeconds: number;
  /** Host suffixes records may be pushed to; null only in mock mode, where any public HTTPS host is allowed. */
  readonly dataPushHosts: string[] | null;
  /** Why ABDM features are switched off, or undefined when usable. The rest of the application is unaffected. */
  readonly disabledReason?: string;

  constructor(config: ConfigService<Env, true>) {
    const get = <K extends keyof Env>(k: K) => config.get(k, { infer: true }) as Env[K];
    this.mode = get('ABDM_MODE');
    const d = DEFAULTS[this.mode];
    this.gatewayUrl = get('ABDM_GATEWAY_URL') ?? d.gateway;
    this.abhaUrl = get('ABDM_ABHA_URL') ?? d.abha ?? '';
    this.cmId = get('ABDM_CM_ID') ?? d.cmId;
    this.addressSuffix = d.suffix;
    this.phrShareUrl = get('ABDM_PHR_SHARE_URL') ?? d.phrShare;
    this.phrUrl = (get('ABDM_PHR_URL') ?? d.phr).replace(/\/$/, '');
    this.clientId = get('ABDM_CLIENT_ID') ?? 'mock-client';
    this.clientSecret = get('ABDM_CLIENT_SECRET') ?? 'mock-secret';
    const key = get('ABDM_DATA_KEY');
    this.dataKey = key ? Buffer.from(key, 'base64') : undefined;
    this.callbackBaseUrl = get('ABDM_CALLBACK_BASE_URL')?.replace(/\/+$/, '') ?? (this.mode === 'mock' ? 'https://bridge.mock.invalid' : undefined);
    this.shareTokenExpirySeconds = get('ABDM_SHARE_TOKEN_EXPIRY_SECONDS');
    const hosts = (get('ABDM_DATA_PUSH_HOSTS') ?? 'ndhm.gov.in,abdm.gov.in').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean);
    this.dataPushHosts = this.mode === 'mock' && !get('ABDM_DATA_PUSH_HOSTS') ? null : hosts;

    if (this.mode === 'mock' && get('NODE_ENV') === 'production') this.disabledReason = 'Mock ABDM mode is never available in production';
    else if (!this.dataKey) this.disabledReason = 'ABDM_DATA_KEY is not configured';
    else if (!this.abhaUrl) this.disabledReason = 'ABDM_ABHA_URL is not configured';
  }

  assertEnabled() {
    if (this.disabledReason) {
      throw new ServiceUnavailableException({ message: `ABDM is not available: ${this.disabledReason}`, code: 'ABDM_NOT_CONFIGURED' });
    }
  }
}
