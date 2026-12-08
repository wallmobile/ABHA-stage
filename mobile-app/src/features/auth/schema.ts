import { z } from 'zod';

export const loginSchema = z.object({
  tenantCode: z
    .string()
    .trim()
    .regex(/^([a-z0-9][a-z0-9-]*)?$/, 'Hospital code uses lowercase letters, digits and hyphens')
    .optional(),
  email: z.string().trim().email('Enter a valid email address'),
  password: z.string().min(1, 'Password is required'),
});
export type LoginForm = z.infer<typeof loginSchema>;

// Mirrors the backend password policy (assertStrongPassword) so users see problems before submitting.
export const HOSPITAL_TYPES = [
  { value: 'CLINIC', label: 'Clinic' },
  { value: 'HOSPITAL', label: 'Hospital' },
  { value: 'NURSING_HOME', label: 'Nursing home' },
  { value: 'DIAGNOSTIC', label: 'Diagnostic centre' },
] as const;

const basicFields = {
  name: z.string().trim().min(2, 'Enter your full name'),
  email: z.string().trim().email('Enter a valid email address'),
  // Optional contact detail only: there is no mobile OTP / verification in this release.
  mobile: z
    .string()
    .trim()
    .regex(/^([6-9]\d{9})?$/, 'Enter a 10-digit mobile number')
    .optional(),
  password: z
    .string()
    .min(12, 'Use at least 12 characters')
    .regex(/[a-z]/, 'Include a lower-case letter')
    .regex(/[A-Z]/, 'Include an upper-case letter')
    .regex(/\d/, 'Include a digit'),
  confirmPassword: z.string(),
};

const hospitalFields = {
  hospitalName: z.string().trim().min(2, 'Enter the hospital or clinic name'),
  hospitalType: z.enum(['CLINIC', 'HOSPITAL', 'NURSING_HOME', 'DIAGNOSTIC'], { message: 'Select a type' }),
  registrationNumber: z.string().trim().optional(),
  address: z.string().trim().min(5, 'Enter the full address'),
  city: z.string().trim().min(2, 'Enter the city'),
  state: z.string().trim().min(2, 'Enter the state'),
};

const passwordsMatch = {
  check: (v: { password: string; confirmPassword: string }) => v.password === v.confirmPassword,
  opts: { message: 'Passwords do not match', path: ['confirmPassword'] as string[] },
};

export const basicInfoSchema = z.object(basicFields).refine(passwordsMatch.check, passwordsMatch.opts);
export const hospitalInfoSchema = z.object(hospitalFields);
export const signupSchema = z.object({ ...basicFields, ...hospitalFields }).refine(passwordsMatch.check, passwordsMatch.opts);
export type SignupForm = z.infer<typeof signupSchema>;
