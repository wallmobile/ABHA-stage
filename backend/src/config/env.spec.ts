import { parseTrustProxy } from '../common/trust-proxy';
import { validateEnv } from './env';

const base = {
  DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
  JWT_ACCESS_SECRET: 'x'.repeat(32),
};

describe('validateEnv', () => {
  it('applies defaults', () => {
    const env = validateEnv(base);
    expect(env.API_PORT).toBe(3000);
    expect(env.ABDM_MODE).toBe('mock');
    expect(env.CORS_ORIGINS).toEqual([]);
  });

  it('rejects a short JWT secret', () => {
    expect(() => validateEnv({ ...base, JWT_ACCESS_SECRET: 'short' })).toThrow(/JWT_ACCESS_SECRET/);
  });

  it('rejects a missing database url', () => {
    expect(() => validateEnv({ JWT_ACCESS_SECRET: base.JWT_ACCESS_SECRET })).toThrow(/DATABASE_URL/);
  });

  it('trusts only named proxies for the client address, never everyone', () => {
    expect(validateEnv(base).TRUST_PROXY).toBe('loopback');
    for (const bad of ['true', 'TRUE', '*']) expect(() => validateEnv({ ...base, TRUST_PROXY: bad })).toThrow('TRUST_PROXY');
    expect(parseTrustProxy('loopback')).toBe('loopback');
    expect(parseTrustProxy(' 10.0.0.5 ,10.1.0.0/16 ')).toBe('10.0.0.5, 10.1.0.0/16');
    expect(parseTrustProxy('2')).toBe(2);
    expect(parseTrustProxy('none')).toBe(false);
  });

  it('requires ABDM credentials outside mock mode', () => {
    expect(() => validateEnv({ ...base, ABDM_MODE: 'sandbox' })).toThrow(/ABDM_CLIENT_ID/);
    expect(validateEnv({ ...base, ABDM_MODE: 'sandbox', ABDM_CLIENT_ID: 'a', ABDM_CLIENT_SECRET: 'b' }).ABDM_MODE).toBe('sandbox');
  });
});
