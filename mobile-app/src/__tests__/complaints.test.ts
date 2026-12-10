import { complaintsText, parseComplaints } from '../features/clinical/schemas';

describe('parseComplaints', () => {
  it('reads one complaint per line with an optional duration', () => {
    expect(parseComplaints('Fever - 3 days\n\n  Cough  \nPain - left knee - 2 weeks')).toEqual({
      complaints: [
        { complaint: 'Fever', duration: '3 days' },
        { complaint: 'Cough' },
        { complaint: 'Pain - left knee', duration: '2 weeks' },
      ],
    });
  });

  it('keeps hyphenated words whole', () => {
    expect(parseComplaints('Follow-up of x-ray').complaints).toEqual([{ complaint: 'Follow-up of x-ray' }]);
  });

  it('allows no complaints at all', () => {
    expect(parseComplaints('  \n ')).toEqual({ complaints: [] });
  });

  it('reports what the server would refuse', () => {
    expect(parseComplaints('X').error).toBe('Check this complaint: "X"');
    expect(parseComplaints(`Fever - ${'d'.repeat(61)}`).error).toMatch(/Fever/);
    expect(parseComplaints(Array.from({ length: 21 }, (_, i) => `Complaint ${i}`).join('\n')).error).toBe('At most 20 complaints');
  });

  it('round-trips through the edit text', () => {
    const list = [{ complaint: 'Fever', duration: '3 days' }, { complaint: 'Cough' }];
    expect(parseComplaints(complaintsText(list)).complaints).toEqual(list);
  });
});
