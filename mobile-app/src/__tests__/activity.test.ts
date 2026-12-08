import { activityDetail, activityTitle, timeAgo } from '../features/overview/activity';

describe('activity labels', () => {
  it('maps known audit actions to readable titles and details', () => {
    expect(activityTitle('appointment.book')).toBe('Appointment booked');
    expect(activityDetail('appointment.book', 'Appointment')).toBe('New appointment');
  });

  it('falls back to a readable form of an unknown action and the resource type', () => {
    expect(activityTitle('stock.adjust')).toBe('Stock adjust');
    expect(activityDetail('stock.adjust', 'InventoryItem')).toBe('InventoryItem');
  });
});

describe('timeAgo', () => {
  const now = new Date('2026-10-15T10:00:00Z').getTime();
  it.each([
    ['2026-10-15T09:59:50Z', 'just now'],
    ['2026-10-15T09:58:00Z', '2 min ago'],
    ['2026-10-15T07:00:00Z', '3 hr ago'],
    ['2026-10-13T10:00:00Z', '2 d ago'],
  ])('%s -> %s', (iso, expected) => {
    expect(timeAgo(iso, now)).toBe(expected);
  });
});
