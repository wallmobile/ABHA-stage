import { basicInfoSchema, hospitalInfoSchema, signupSchema } from '../features/auth/schema';

const valid = {
  name: 'Asha Rao',
  email: 'asha@example.com',
  password: 'Str0ngPassword1',
  confirmPassword: 'Str0ngPassword1',
  hospitalName: 'Sunrise Clinic',
  hospitalType: 'CLINIC',
  address: '12 MG Road',
  city: 'Pune',
  state: 'Maharashtra',
};

describe('signupSchema', () => {
  it('accepts a complete, strong submission', () => {
    expect(signupSchema.safeParse(valid).success).toBe(true);
  });

  it.each([
    ['short password', { password: 'Ab1', confirmPassword: 'Ab1' }],
    ['no upper-case', { password: 'strongpassword12', confirmPassword: 'strongpassword12' }],
    ['no digit', { password: 'StrongPasswordXX', confirmPassword: 'StrongPasswordXX' }],
    ['invalid email', { email: 'not-an-email' }],
    ['blank name', { name: ' ' }],
    ['bad mobile', { mobile: '12345' }],
    ['missing hospital type', { hospitalType: undefined }],
    ['short address', { address: 'x' }],
  ])('rejects %s', (_label, patch) => {
    expect(signupSchema.safeParse({ ...valid, ...patch }).success).toBe(false);
  });

  it('reports a mismatch on confirmPassword', () => {
    const r = signupSchema.safeParse({ ...valid, confirmPassword: 'Different1Password' });
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.issues[0].path).toEqual(['confirmPassword']);
  });
});

describe('step schemas', () => {
  it('accepts an empty optional mobile', () => {
    expect(basicInfoSchema.safeParse({ ...valid, mobile: '' }).success).toBe(true);
    expect(basicInfoSchema.safeParse({ ...valid, mobile: '9876543210' }).success).toBe(true);
  });

  it('validates hospital details on their own', () => {
    expect(hospitalInfoSchema.safeParse(valid).success).toBe(true);
    expect(hospitalInfoSchema.safeParse({ ...valid, city: '' }).success).toBe(false);
  });
});
