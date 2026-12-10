import { safeErrorSummary } from './safe-error';

describe('safeErrorSummary', () => {
  it('never repeats the message, which can hold the data the error was about', () => {
    const e = Object.assign(new Error('Invalid `prisma.patient.create()` invocation: data: { fullName: "Asha Verma", phone: "+919800000001", note: "HIV positive" }'), { code: 'P2002' });
    e.name = 'PrismaClientKnownRequestError';
    const s = safeErrorSummary(e);
    expect(s).toMatch(/^PrismaClientKnownRequestError P2002/);
    expect(s).not.toMatch(/Asha|9800000001|HIV|fullName|invocation/);
  });

  it('keeps a short code and the place, drops anything odd, and copes with non-errors', () => {
    expect(safeErrorSummary(Object.assign(new Error('x'), { code: 'ECONNRESET' }))).toMatch(/^Error ECONNRESET/);
    expect(safeErrorSummary(Object.assign(new Error('x'), { code: 'a value with spaces and Asha Verma' }))).toMatch(/^Error( at|$)/);
    expect(safeErrorSummary('Asha Verma')).toBe('string');
    expect(safeErrorSummary(undefined)).toBe('undefined');
  });
});
