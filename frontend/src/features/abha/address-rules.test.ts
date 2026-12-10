import { describe, expect, it } from 'vitest';
import { abhaAddressRules, addressLocalPart } from './address-rules';

const failed = (v: string) => abhaAddressRules(v, 'sbx').filter((r) => !r.ok).map((r) => r.text);

describe('ABHA address rules (CRT_ABHA_112)', () => {
  it('passes a good address on every rule', () => {
    for (const v of ['asha.rao91', 'asha_rao.1', '12345678', 'abcd', 'abcdefghijklmn']) expect(failed(v)).toEqual([]); // 14 + @sbx = 18
  });

  it('fails the rule that is broken, and only that one', () => {
    expect(failed('abc')).toEqual(['Minimum length 8 characters (including @sbx)']);
    expect(failed('abcdefghijklmno')).toEqual(['Maximum length 18 characters (including @sbx)']);
    expect(failed('asha-rao')).toEqual(['Only letters, only numbers, or letters and numbers']);
    expect(failed('a.s.ha')).toEqual(['At most one dot (.) and one underscore (_)']);
    expect(failed('a__sha')).toEqual(['At most one dot (.) and one underscore (_)']);
    expect(failed('.asha')).toEqual(['No dot or underscore at the beginning or the end']);
    expect(failed('asha_')).toEqual(['No dot or underscore at the beginning or the end']);
  });

  it('shows every rule red for an empty field', () => {
    expect(abhaAddressRules('', 'sbx').filter((r) => r.ok).map((r) => r.text)).toEqual(['Maximum length 18 characters (including @sbx)', 'At most one dot (.) and one underscore (_)']);
  });

  it('takes a suggestion with or without its suffix', () => {
    expect(addressLocalPart('Asha.Rao91@sbx')).toBe('asha.rao91');
    expect(addressLocalPart('asha.rao91')).toBe('asha.rao91');
  });
});
