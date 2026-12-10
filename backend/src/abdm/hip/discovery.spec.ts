import { genderOf, matchCandidates, mobile10, namesMatch } from './discovery';

const c = (id: string, fullName: string, gender = 'FEMALE', year = 1988) => ({ id, fullName, gender, dateOfBirth: new Date(`${year}-07-05T00:00:00Z`) });

describe('discovery matching', () => {
  it('reads mobile numbers in the forms ABDM and patients use', () => {
    expect(mobile10('+91-9876543210')).toBe('9876543210');
    expect(mobile10('919876543210')).toBe('9876543210');
    expect(mobile10('09876543210')).toBe('9876543210');
    expect(mobile10('98765')).toBeNull();
    expect(mobile10(undefined)).toBeNull();
  });

  it('maps ABDM gender letters', () => {
    expect([genderOf('M'), genderOf('f'), genderOf('O'), genderOf('X')]).toEqual(['MALE', 'FEMALE', 'OTHER', null]);
  });

  it('matches names despite case, spelling and extra parts, and refuses different people', () => {
    expect(namesMatch('ASHA RAO', 'Asha Simulated Rao')).toBe(true);
    expect(namesMatch('Mohd. Irfan', 'Mohammed Irfan')).toBe(true);
    expect(namesMatch('Priya Sharma', 'Priyaa Sharma')).toBe(true);
    expect(namesMatch('Priya Sharma', 'Rahul Sharma')).toBe(false);
    expect(namesMatch('', 'Asha')).toBe(false);
  });

  it('narrows a mobile match by name, gender and a year of birth within five years', () => {
    const list = [c('a', 'Asha Rao'), c('b', 'Asha Rao', 'MALE'), c('c', 'Asha Rao', 'FEMALE', 1980), c('d', 'Kiran Rao'), c('e', 'Asha Rao', 'FEMALE', 1993)];
    expect(matchCandidates({ mobile: '9876543210', name: 'Asha Rao', gender: 'FEMALE', yearOfBirth: 1988 }, list).map((x) => x.id)).toEqual(['a', 'e']);
  });
});
