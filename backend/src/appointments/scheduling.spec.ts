import { generateSlots, hasOverlap, matchSlot, parseHHMM, TRANSITIONS } from './scheduling';

const TZ = 'Asia/Kolkata';
// 2030-05-15 is a Wednesday (dayOfWeek 3).
const wed = [{ dayOfWeek: 3, startMinute: 9 * 60, endMinute: 11 * 60, slotMinutes: 30 }];

describe('scheduling', () => {
  it('generates grid slots that fit inside the window', () => {
    const slots = generateSlots(wed, '2030-05-15', TZ);
    expect(slots).toHaveLength(4);
    expect(slots[0].startsAt.toISOString()).toBe('2030-05-15T03:30:00.000Z'); // 09:00 IST
    expect(slots[3].endsAt.toISOString()).toBe('2030-05-15T05:30:00.000Z'); // 11:00 IST
  });

  it('returns no slots on days without a schedule', () => {
    expect(generateSlots(wed, '2030-05-16', TZ)).toEqual([]);
  });

  it('drops a trailing slot that would overrun the window', () => {
    const odd = [{ dayOfWeek: 3, startMinute: 540, endMinute: 590, slotMinutes: 30 }];
    expect(generateSlots(odd, '2030-05-15', TZ)).toHaveLength(1);
  });

  it('matches only exact slot boundaries', () => {
    const ok = matchSlot(wed, new Date('2030-05-15T04:00:00.000Z'), TZ); // 09:30 IST
    expect(ok?.visitDate).toBe('2030-05-15');
    expect(ok?.endsAt.toISOString()).toBe('2030-05-15T04:30:00.000Z');
    expect(matchSlot(wed, new Date('2030-05-15T04:10:00.000Z'), TZ)).toBeNull(); // off-grid
    expect(matchSlot(wed, new Date('2030-05-15T05:30:00.000Z'), TZ)).toBeNull(); // 11:00 = window end
    expect(matchSlot(wed, new Date('2030-05-15T02:30:00.000Z'), TZ)).toBeNull(); // before window
    expect(matchSlot(wed, new Date('2030-05-15T04:00:00.500Z'), TZ)).toBeNull(); // sub-minute
  });

  it('uses the facility-local calendar day, not UTC', () => {
    // 23:30 IST on Tue the 14th is 18:00Z the 14th; 00:30 IST on Wed is 19:00Z on the 14th.
    const night = [{ dayOfWeek: 3, startMinute: 0, endMinute: 60, slotMinutes: 30 }];
    const hit = matchSlot(night, new Date('2030-05-14T19:00:00.000Z'), TZ);
    expect(hit?.visitDate).toBe('2030-05-15');
  });

  it('parses and validates HH:MM', () => {
    expect(parseHHMM('09:30')).toBe(570);
    expect(parseHHMM('24:00')).toBe(1440);
    expect(parseHHMM('9:30')).toBeNull();
    expect(parseHHMM('25:00')).toBeNull();
  });

  it('detects overlapping windows only on the same day', () => {
    expect(hasOverlap([{ dayOfWeek: 1, startMinute: 0, endMinute: 60 }, { dayOfWeek: 1, startMinute: 30, endMinute: 90 }])).toBe(true);
    expect(hasOverlap([{ dayOfWeek: 1, startMinute: 0, endMinute: 60 }, { dayOfWeek: 2, startMinute: 30, endMinute: 90 }])).toBe(false);
    expect(hasOverlap([{ dayOfWeek: 1, startMinute: 0, endMinute: 60 }, { dayOfWeek: 1, startMinute: 60, endMinute: 90 }])).toBe(false);
  });

  it('never allows leaving a terminal state', () => {
    for (const s of ['COMPLETED', 'CANCELLED', 'NO_SHOW']) expect(TRANSITIONS[s]).toEqual([]);
  });
});
