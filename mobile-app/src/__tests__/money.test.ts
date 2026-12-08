import { formatMoney, parseRupees } from '../features/billing/money';

describe('parseRupees', () => {
  it.each([
    ['500', 50000],
    ['500.5', 50050],
    ['500.05', 50005],
    ['0.01', 1],
    [' 1200.00 ', 120000],
  ])('parses %s', (input, paise) => expect(parseRupees(input)).toBe(paise));

  it.each(['', 'abc', '-5', '5.123', '1e3', '0', '0.00', '1,000', '12.'])('rejects %p', (input) => {
    expect(parseRupees(input)).toBeNull();
  });

  it('is exact where floating point is not', () => {
    // 0.1 + 0.2 style errors must never appear.
    expect(parseRupees('19.99')).toBe(1999);
    expect(parseRupees('1.15')).toBe(115);
  });
});

describe('formatMoney', () => {
  it('formats paise with grouping', () => {
    expect(formatMoney(0)).toBe('₹0.00');
    expect(formatMoney(5)).toBe('₹0.05');
    expect(formatMoney(123456789)).toBe('₹1,234,567.89');
  });
});
