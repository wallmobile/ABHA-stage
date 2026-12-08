import { facilityToday, parseCalendarDate } from './local-time';

describe('calendar dates', () => {
  it('accepts only real dates', () => {
    expect(parseCalendarDate('2032-02-29')?.toISOString()).toBe('2032-02-29T00:00:00.000Z');
    for (const bad of ['2031-02-29', '2031-02-31', '2031-04-31', '2031-13-01', '2031-1-01', '31-01-2031', '']) {
      expect(parseCalendarDate(bad)).toBeNull();
    }
  });

  it("uses the facility's own date, not UTC's", () => {
    // 19:00 UTC on 25 May is 00:30 on 26 May in India.
    expect(facilityToday(new Date('2030-05-25T19:00:00Z'), 'Asia/Kolkata').toISOString()).toBe('2030-05-26T00:00:00.000Z');
    expect(facilityToday(new Date('2030-05-25T17:00:00Z'), 'Asia/Kolkata').toISOString()).toBe('2030-05-25T00:00:00.000Z');
  });
});
