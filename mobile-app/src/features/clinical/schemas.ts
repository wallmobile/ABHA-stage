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
  instructions: z.string().trim().max(300).optional().transform((v) => v || undefined),
  route: z.enum(['', 'ORAL', 'SUBLINGUAL', 'TOPICAL', 'INHALATION', 'NASAL', 'OPHTHALMIC', 'OTIC', 'RECTAL', 'VAGINAL', 'TRANSDERMAL', 'INTRAVENOUS', 'INTRAMUSCULAR', 'SUBCUTANEOUS', 'OTHER'])
    .optional().transform((v) => v || undefined),
  timing: z.enum(['', 'BEFORE_FOOD', 'AFTER_FOOD', 'WITH_FOOD', 'EMPTY_STOMACH', 'BEDTIME', 'AS_NEEDED']).optional().transform((v) => v || undefined),
});
export type RxItem = z.output<typeof rxItemSchema>;

/** Route choices shown on the phone (the common ones; the API accepts the full list). */
export const ROUTE_OPTIONS = [
  { value: '', label: 'Not set' }, { value: 'ORAL', label: 'By mouth' }, { value: 'TOPICAL', label: 'On skin' },
  { value: 'INHALATION', label: 'Inhaled' }, { value: 'OPHTHALMIC', label: 'Eye' }, { value: 'OTIC', label: 'Ear' },
  { value: 'NASAL', label: 'Nose' }, { value: 'SUBLINGUAL', label: 'Under tongue' }, { value: 'INTRAMUSCULAR', label: 'IM injection' },
  { value: 'INTRAVENOUS', label: 'IV' }, { value: 'SUBCUTANEOUS', label: 'SC injection' }, { value: 'OTHER', label: 'Other' },
] as const;
export const TIMING_OPTIONS = [
  { value: '', label: 'Not set' }, { value: 'BEFORE_FOOD', label: 'Before food' }, { value: 'AFTER_FOOD', label: 'After food' },
  { value: 'WITH_FOOD', label: 'With food' }, { value: 'EMPTY_STOMACH', label: 'Empty stomach' }, { value: 'BEDTIME', label: 'Bedtime' },
  { value: 'AS_NEEDED', label: 'When needed' },
] as const;
const LABELS: Record<string, string> = Object.fromEntries([...ROUTE_OPTIONS, ...TIMING_OPTIONS].map((o) => [o.value, o.label]));
LABELS.RECTAL = 'Rectal';
LABELS.VAGINAL = 'Vaginal';
LABELS.TRANSDERMAL = 'Skin patch';

/** "By mouth, after food" style summary for a prescription line; empty when neither is set. */
export function howToTake(route?: string | null, timing?: string | null): string {
  return [route ? LABELS[route] ?? route : null, timing ? (LABELS[timing] ?? timing).toLowerCase() : null].filter(Boolean).join(', ');
}

export interface Complaint { complaint: string; duration?: string }

/**
 * One complaint per line; the text after the last " - " is the duration ("Pain - left knee - 2 weeks").
 * Lines the server would refuse, or more than its limit of 20, are reported rather than silently changed.
 */
export function parseComplaints(text: string): { complaints: Complaint[]; error?: string } {
  const complaints = text.split('\n').map((l) => l.trim()).filter(Boolean).map((l): Complaint => {
    const at = l.lastIndexOf(' - ');
    if (at < 0) return { complaint: l };
    const complaint = l.slice(0, at).trim();
    const duration = l.slice(at + 3).trim();
    return duration ? { complaint, duration } : { complaint };
  });
  if (complaints.length > 20) return { complaints, error: 'At most 20 complaints' };
  const bad = complaints.find((c) => c.complaint.length < 2 || c.complaint.length > 200 || (c.duration?.length ?? 0) > 60);
  if (bad) return { complaints, error: `Check this complaint: "${bad.complaint || '(empty)'}"` };
  return { complaints };
}

export const complaintsText = (list: Complaint[]) => list.map((c) => (c.duration ? `${c.complaint} - ${c.duration}` : c.complaint)).join('\n');
