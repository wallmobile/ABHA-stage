import { addDays, calendarDate, formatTime, localDate, newIdempotencyKey, nextDays } from '../features/appointments/time';
import { registerPatientSchema } from '../features/patients/schema';

const valid = { fullName: 'Asha Verma', dateOfBirth: '1990-04-23', gender: 'FEMALE', phone: '+919800000000' } as const;

describe('registerPatientSchema', () => {
  it('accepts a complete registration', () => {
    expect(registerPatientSchema.safeParse(valid).success).toBe(true);
  });

  it.each([
    ['impossible date', { dateOfBirth: '1990-02-31' }],
    ['future date', { dateOfBirth: '2999-01-01' }],
    ['wrong format', { dateOfBirth: '23/04/1990' }],
    ['short phone', { phone: '12345' }],
    ['letters in phone', { phone: '98OO000000' }],
    ['one-letter name', { fullName: 'A' }],
    ['unknown gender', { gender: 'ROBOT' }],
  ])('rejects %s', (_label, patch) => {
    expect(registerPatientSchema.safeParse({ ...valid, ...patch }).success).toBe(false);
  });

  it('allows empty optional email and address', () => {
    expect(registerPatientSchema.safeParse({ ...valid, email: '', address: '' }).success).toBe(true);
  });
});

describe('facility-local time helpers', () => {
  it('uses the facility timezone for the calendar day', () => {
    // 19:00Z on the 14th is already 00:30 on the 15th in India.
    const instant = new Date('2030-05-14T19:00:00.000Z');
    expect(localDate(instant, 'Asia/Kolkata')).toBe('2030-05-15');
    expect(localDate(instant, 'UTC')).toBe('2030-05-14');
  });

  it('formats slot times in the facility timezone', () => {
    expect(formatTime('2030-05-15T04:00:00.000Z', 'Asia/Kolkata').toLowerCase()).toMatch(/^09:30\s?am$/);
  });

  it('adds days across month boundaries', () => {
    expect(addDays('2030-05-31', 1)).toBe('2030-06-01');
    expect(nextDays('2030-12-30', 3)).toEqual(['2030-12-30', '2030-12-31', '2031-01-01']);
  });

  it('creates distinct idempotency keys of valid shape', () => {
    const a = newIdempotencyKey();
    expect(a).toMatch(/^[\w-]{8,100}$/);
    expect(newIdempotencyKey()).not.toBe(a);
  });
});

describe('calendarDate', () => {
  it('shows the date part of what the server sends, without moving it across a time zone', () => {
    expect(calendarDate('1991-08-17T00:00:00.000Z')).toBe('1991-08-17');
    expect(calendarDate('1991-08-17')).toBe('1991-08-17');
  });
  it('leaves anything else as it is', () => {
    expect(calendarDate('unknown')).toBe('unknown');
  });
});
