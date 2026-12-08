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

  it('requires ABDM credentials outside mock mode', () => {
    expect(() => validateEnv({ ...base, ABDM_MODE: 'sandbox' })).toThrow(/ABDM_CLIENT_ID/);
    expect(validateEnv({ ...base, ABDM_MODE: 'sandbox', ABDM_CLIENT_ID: 'a', ABDM_CLIENT_SECRET: 'b' }).ABDM_MODE).toBe('sandbox');
  });
});
