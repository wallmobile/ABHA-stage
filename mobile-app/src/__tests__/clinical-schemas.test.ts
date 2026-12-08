import { diagnosisSchema, rxItemSchema, vitalsPayload, vitalsSchema } from '../features/clinical/schemas';

describe('vitalsSchema', () => {
  it('accepts a normal set and ignores blanks', () => {
    const r = vitalsSchema.safeParse({ systolic: '120', diastolic: '80', pulse: '72', temperatureC: '36.8', spo2: '' });
    expect(r.success).toBe(true);
    if (r.success) expect(vitalsPayload(r.data)).toEqual({ systolic: 120, diastolic: 80, pulse: 72, temperatureC: 36.8 });
  });

  it('requires at least one measurement', () => {
    expect(vitalsSchema.safeParse({}).success).toBe(false);
    expect(vitalsSchema.safeParse({ pulse: '' }).success).toBe(false);
  });

  it.each([
    ['diastolic above systolic', { systolic: '80', diastolic: '90' }],
    ['implausible pulse', { pulse: '900' }],
    ['non-numeric', { pulse: 'fast' }],
    ['fractional pulse', { pulse: '72.5' }],
    ['SpO2 over 100', { spo2: '101' }],
  ])('rejects %s', (_l, v) => expect(vitalsSchema.safeParse(v).success).toBe(false));
});

describe('diagnosisSchema and rxItemSchema', () => {
  it('validates codes', () => {
    expect(diagnosisSchema.safeParse({ description: 'Viral URI', code: 'J06.9', type: 'PRIMARY' }).success).toBe(true);
    expect(diagnosisSchema.safeParse({ description: 'Viral URI', code: 'junk code', type: 'PRIMARY' }).success).toBe(false);
  });

  it('coerces and bounds prescription numbers', () => {
    const ok = rxItemSchema.safeParse({ medicineName: 'Paracetamol', dose: '500 mg', frequency: 'TID', durationDays: '3', quantity: '9' });
    expect(ok.success).toBe(true);
    expect(rxItemSchema.safeParse({ medicineName: 'Paracetamol', dose: '500 mg', frequency: 'TID', durationDays: '0', quantity: '9' }).success).toBe(false);
  });
});
