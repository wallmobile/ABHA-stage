import { z } from 'zod';

const optionalNumber = (min: number, max: number, label: string, integer = true) =>
  z
    .string()
    .trim()
    .optional()
    .refine((v) => v === undefined || v === '' || (/^\d+(\.\d+)?$/.test(v) && Number(v) >= min && Number(v) <= max && (!integer || Number.isInteger(Number(v)))), {
      message: `${label} must be ${integer ? 'a whole number ' : ''}between ${min} and ${max}`,
    });

export const vitalsSchema = z
  .object({
    systolic: optionalNumber(40, 300, 'Systolic'),
    diastolic: optionalNumber(20, 200, 'Diastolic'),
    pulse: optionalNumber(20, 300, 'Pulse'),
    respiratoryRate: optionalNumber(4, 80, 'Respiratory rate'),
    spo2: optionalNumber(30, 100, 'SpO2'),
    temperatureC: optionalNumber(25, 45, 'Temperature', false),
    weightKg: optionalNumber(0.3, 500, 'Weight', false),
    heightCm: optionalNumber(20, 260, 'Height', false),
  })
  .refine((v) => Object.values(v).some((x) => x && x !== ''), { message: 'Enter at least one measurement', path: ['pulse'] })
  .refine((v) => !v.systolic || !v.diastolic || Number(v.diastolic) < Number(v.systolic), {
    message: 'Diastolic must be lower than systolic',
    path: ['diastolic'],
  });
export type VitalsForm = z.infer<typeof vitalsSchema>;

/** Strips blanks and converts the remaining strings to numbers for the API. */
export function vitalsPayload(v: VitalsForm): Record<string, number> {
  return Object.fromEntries(Object.entries(v).filter(([, x]) => x && x !== '').map(([k, x]) => [k, Number(x)]));
}

export const diagnosisSchema = z.object({
  description: z.string().trim().min(2, 'Describe the diagnosis').max(300),
  code: z.string().trim().regex(/^([A-Z][0-9A-Z.]{1,9})?$/, 'Use an ICD-10 style code such as J06.9').optional(),
  type: z.enum(['PRIMARY', 'SECONDARY']),
});

export const rxItemSchema = z.object({
  medicineName: z.string().trim().min(2, 'Medicine name is required').max(120),
  dose: z.string().trim().min(1, 'Dose is required').max(60),
  frequency: z.string().trim().min(1, 'Frequency is required').max(60),
  durationDays: z.coerce.number().int().min(1, 'At least 1 day').max(365),
  quantity: z.coerce.number().int().min(1, 'At least 1').max(1000),
});
