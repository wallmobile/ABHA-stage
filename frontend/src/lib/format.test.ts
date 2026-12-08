import { describe, expect, it } from 'vitest';
import { formatMoney, formatNumber, humanizeAction, percentChange, timeAgo } from './format';

describe('formatMoney', () => {
  it('formats integer paise as rupees with Indian digit grouping', () => {
    expect(formatMoney(0)).toBe('₹0.00');
    expect(formatMoney(12550)).toBe('₹125.50');
    expect(formatMoney(123456789)).toBe('₹12,34,567.89');
  });

  it('keeps the sign for negative amounts (refunds)', () => {
    expect(formatMoney(-500)).toBe('-₹5.00');
  });
});

describe('percentChange', () => {
  it('returns null without a baseline instead of inventing a percentage', () => {
    expect(percentChange(5, 0)).toBeNull();
  });

  it('computes growth and decline', () => {
    expect(percentChange(150, 100)).toBe(50);
    expect(percentChange(50, 100)).toBe(-50);
  });
});

describe('timeAgo', () => {
  const now = new Date('2026-10-15T10:00:00Z').getTime();
  it.each([
    ['2026-10-15T09:59:40Z', 'just now'],
    ['2026-10-15T09:58:00Z', '2 mins ago'],
    ['2026-10-15T07:00:00Z', '3 hours ago'],
    ['2026-10-13T10:00:00Z', '2 days ago'],
  ])('%s -> %s', (iso, expected) => {
    expect(timeAgo(iso, now)).toBe(expected);
  });
});

describe('misc formatting', () => {
  it('humanizes audit action codes', () => {
    expect(humanizeAction('tenant.suspended')).toBe('Tenant suspended');
    expect(humanizeAction('auth.login')).toBe('Auth login');
  });

  it('groups large counts in the Indian style', () => {
    expect(formatNumber(1250000)).toBe('12,50,000');
  });
});
