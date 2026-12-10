import { parseOutcome } from './validator';

describe('official validator outcome', () => {
  it('fails on errors and fatal issues, keeps warnings, ignores information', () => {
    const r = parseOutcome({
      resourceType: 'OperationOutcome',
      issue: [
        { severity: 'information', diagnostics: 'All OK' },
        { severity: 'warning', details: { text: 'Display does not match' }, expression: ['Bundle.entry[3].resource.code.coding[0]'] },
        { severity: 'error', diagnostics: 'Minimum required = 1, but only found 0', location: ['Bundle.entry[5].resource'] },
      ],
    });
    expect(r.status).toBe('FAILED');
    expect(r.issues).toEqual([
      { severity: 'warning', path: 'Bundle.entry[3].resource.code.coding[0]', message: 'Display does not match' },
      { severity: 'error', path: 'Bundle.entry[5].resource', message: 'Minimum required = 1, but only found 0' },
    ]);
    expect(parseOutcome({ resourceType: 'OperationOutcome', issue: [{ severity: 'fatal', diagnostics: 'Unable to parse' }] }).status).toBe('FAILED');
  });

  it('passes when only warnings remain, and reads a bundle of outcomes', () => {
    const r = parseOutcome({
      resourceType: 'Bundle',
      entry: [{ resource: { resourceType: 'OperationOutcome', issue: [{ severity: 'warning', diagnostics: 'Best practice' }] } }],
    });
    expect(r).toEqual({ status: 'PASSED', issues: [{ severity: 'warning', path: '', message: 'Best practice' }] });
  });

  it('refuses output that is not an outcome', () => {
    expect(() => parseOutcome({ resourceType: 'Patient' })).toThrow('did not produce an OperationOutcome');
  });
});
