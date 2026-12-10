import type { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env';
import { AbdmSettings } from './settings';

const settings = (values: Record<string, unknown>) =>
  new AbdmSettings({ get: (k: string) => (k === 'ABDM_SHARE_TOKEN_EXPIRY_SECONDS' ? 3600 : values[k]) } as unknown as ConfigService<Env, true>);

describe('AbdmSettings: counter QR address', () => {
  it('has the sandbox address for the simulator and the sandbox', () => {
    expect(settings({ ABDM_MODE: 'mock' }).phrShareUrl).toBe('https://phrsbx.abdm.gov.in/share-profile');
    expect(settings({ ABDM_MODE: 'sandbox' }).phrShareUrl).toBe('https://phrsbx.abdm.gov.in/share-profile');
  });

  it('has none for production: it must be configured, never guessed', () => {
    expect(settings({ ABDM_MODE: 'production' }).phrShareUrl).toBeUndefined();
  });

  it('takes the configured address in every mode', () => {
    expect(settings({ ABDM_MODE: 'production', ABDM_PHR_SHARE_URL: 'https://phr.example.test/share' }).phrShareUrl).toBe('https://phr.example.test/share');
  });
});
