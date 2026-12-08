import { loginSchema } from '../features/auth/schema';

describe('loginSchema', () => {
  it('accepts valid credentials with and without a hospital code', () => {
    expect(loginSchema.safeParse({ email: 'a@b.com', password: 'x' }).success).toBe(true);
    expect(loginSchema.safeParse({ tenantCode: 'demo-hospital', email: 'a@b.com', password: 'x' }).success).toBe(true);
  });

  it('rejects a malformed email and empty password', () => {
    const r = loginSchema.safeParse({ email: 'nope', password: '' });
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.issues.map((i) => i.path[0]).sort()).toEqual(['email', 'password']);
  });

  it('rejects an invalid hospital code', () => {
    expect(loginSchema.safeParse({ tenantCode: 'Bad Code!', email: 'a@b.com', password: 'x' }).success).toBe(false);
  });
});
