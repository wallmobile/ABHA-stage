import { howToTake, ROUTE_OPTIONS, rxItemSchema, TIMING_OPTIONS } from '../features/clinical/schemas';

const entry = { medicineName: 'Paracetamol', dose: '500 mg', frequency: 'TID', durationDays: '3', quantity: '9', instructions: '', route: '', timing: '' };

describe('rxItemSchema', () => {
  it('drops unset route, timing and instructions so the API never sees empty strings', () => {
    const r = rxItemSchema.parse(entry);
    expect(r).toEqual({ medicineName: 'Paracetamol', dose: '500 mg', frequency: 'TID', durationDays: 3, quantity: 9 });
    expect(JSON.stringify(r)).not.toContain('route');
  });

  it('keeps chosen route, timing and instructions', () => {
    expect(rxItemSchema.parse({ ...entry, route: 'ORAL', timing: 'AFTER_FOOD', instructions: ' If fever ' })).toMatchObject({
      route: 'ORAL', timing: 'AFTER_FOOD', instructions: 'If fever',
    });
  });

  it('refuses values the API would refuse', () => {
    expect(rxItemSchema.safeParse({ ...entry, route: 'BY_MAGIC' }).success).toBe(false);
    expect(rxItemSchema.safeParse({ ...entry, instructions: 'x'.repeat(301) }).success).toBe(false);
  });

  it('offers only values the API accepts', () => {
    const api = ['ORAL', 'SUBLINGUAL', 'TOPICAL', 'INHALATION', 'NASAL', 'OPHTHALMIC', 'OTIC', 'RECTAL', 'VAGINAL', 'TRANSDERMAL', 'INTRAVENOUS', 'INTRAMUSCULAR', 'SUBCUTANEOUS', 'OTHER'];
    for (const o of ROUTE_OPTIONS) if (o.value) expect(api).toContain(o.value);
    for (const o of TIMING_OPTIONS) if (o.value) expect(rxItemSchema.safeParse({ ...entry, timing: o.value }).success).toBe(true);
  });
});

describe('howToTake', () => {
  it('summarises route and timing', () => {
    expect(howToTake('ORAL', 'AFTER_FOOD')).toBe('By mouth, after food');
    expect(howToTake('TRANSDERMAL', null)).toBe('Skin patch');
    expect(howToTake(null, 'BEDTIME')).toBe('bedtime');
    expect(howToTake(null, null)).toBe('');
  });
});
