import { patientMatchWhere } from './matching';

describe('patientMatchWhere (CRT_ABHA_116)', () => {
  const dob = new Date('1991-07-05T00:00:00Z');

  it('pairs name, date of birth and mobile, each narrowed by a known gender', () => {
    expect(patientMatchWhere({ fullName: '  Asha   RAO ', dateOfBirth: '1991-07-05', phone: '+91 90000 12345', gender: 'FEMALE' })).toEqual([
      { fullNameNormalized: 'asha rao', dateOfBirth: dob, gender: 'FEMALE' },
      { fullNameNormalized: 'asha rao', phone: { endsWith: '9000012345' }, gender: 'FEMALE' },
      { dateOfBirth: dob, phone: { endsWith: '9000012345' }, gender: 'FEMALE' },
    ]);
  });

  it('does not narrow by an undisclosed or missing gender', () => {
    for (const gender of ['UNDISCLOSED', null, undefined] as const) {
      for (const clause of patientMatchWhere({ fullName: 'Asha Rao', dateOfBirth: dob, phone: '9000012345', gender })) {
        expect(clause).not.toHaveProperty('gender');
      }
    }
  });

  it('needs two of the three fields', () => {
    expect(patientMatchWhere({ fullName: 'Asha Rao', gender: 'FEMALE' })).toEqual([]);
    expect(patientMatchWhere({ phone: '9000012345', gender: 'FEMALE' })).toEqual([]);
    expect(patientMatchWhere({ fullName: ' ', dateOfBirth: dob, phone: '' })).toEqual([]);
  });
});
