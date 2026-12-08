import { z } from 'zod';

export const GENDERS = ['FEMALE', 'MALE', 'OTHER', 'UNDISCLOSED'] as const;

export const registerPatientSchema = z.object({
  fullName: z.string().trim().min(2, 'Enter the patient\'s full name').max(120),
  dateOfBirth: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use the format YYYY-MM-DD')
    .refine((v) => {
      const d = new Date(`${v}T00:00:00Z`);
      return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v && d <= new Date() && d.getUTCFullYear() >= 1900;
    }, 'Enter a valid date of birth that is not in the future'),
  gender: z.enum(GENDERS),
  phone: z.string().trim().regex(/^\+?[0-9]{7,15}$/, 'Phone must be 7-15 digits, optionally starting with +'),
  email: z.string().trim().email('Enter a valid email').optional().or(z.literal('')),
  address: z.string().trim().max(500).optional(),
});
export type RegisterPatientForm = z.infer<typeof registerPatientSchema>;

export interface PatientSummary {
  id: string;
  uhid: string;
  fullName: string;
  dateOfBirth: string;
  gender: string;
  phone: string;
}

export interface PatientDetail extends PatientSummary {
  email: string | null;
  address: string | null;
}
