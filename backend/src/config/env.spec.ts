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

  it('refuses development and test values in production', () => {
    const prod = { ...base, NODE_ENV: 'production', ABDM_MODE: 'sandbox', ABDM_CLIENT_ID: 'a', ABDM_CLIENT_SECRET: 'b', JWT_ACCESS_SECRET: 'q7Zk-real-looking-secret-0123456789abcdef' };
    expect(validateEnv(prod).NODE_ENV).toBe('production');
    const testKey = Buffer.from('hms-test-only-key-not-a-secret!!').toString('base64');
    expect(() => validateEnv({ ...prod, JWT_ACCESS_SECRET: 'CHANGE_ME_TO_A_LONG_RANDOM_VALUE_0123456789' })).toThrow(/JWT_ACCESS_SECRET is a placeholder/);
    expect(() => validateEnv({ ...prod, JWT_ACCESS_SECRET: 'x'.repeat(40) })).toThrow(/placeholder/);
    expect(() => validateEnv({ ...prod, DATABASE_URL: 'postgresql://hms:hms_dev_password@db:5432/hms' })).toThrow(/development database password/);
    expect(() => validateEnv({ ...prod, ABDM_DATA_KEY: testKey })).toThrow(/ABDM_DATA_KEY is the test key/);
    expect(() => validateEnv({ ...prod, FILE_DATA_KEY: testKey })).toThrow(/FILE_DATA_KEY is the test key/);
    // Production without ABDM is allowed: mock mode only switches the ABDM features off (AbdmSettings).
    expect(validateEnv({ ...base, NODE_ENV: 'production', JWT_ACCESS_SECRET: prod.JWT_ACCESS_SECRET }).ABDM_MODE).toBe('mock');
    // The same values are fine outside production.
    expect(validateEnv({ ...base, ABDM_DATA_KEY: testKey, DATABASE_URL: 'postgresql://hms:hms_dev_password@localhost:54329/hms' }).ABDM_MODE).toBe('mock');
  });

  it('requires ABDM credentials outside mock mode', () => {
    expect(() => validateEnv({ ...base, ABDM_MODE: 'sandbox' })).toThrow(/ABDM_CLIENT_ID/);
    expect(validateEnv({ ...base, ABDM_MODE: 'sandbox', ABDM_CLIENT_ID: 'a', ABDM_CLIENT_SECRET: 'b' }).ABDM_MODE).toBe('sandbox');
  });
});
