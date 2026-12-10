/**
 * CRT_ABHA_112: the ABHA address rules, printed beside the field, each green when met and red when not.
 * The wording follows the case. The server checks the same rules again (backend/src/abdm/profile.ts, addressProblem).
 */
export function abhaAddressRules(localPart: string, suffix: string): { text: string; ok: boolean }[] {
  const total = localPart.length + suffix.length + 1;
  const dots = localPart.split('.').length - 1;
  const underscores = localPart.split('_').length - 1;
  return [
    { text: `Minimum length 8 characters (including @${suffix})`, ok: total >= 8 },
    { text: `Maximum length 18 characters (including @${suffix})`, ok: total <= 18 },
    { text: 'Only letters, only numbers, or letters and numbers', ok: /^[a-z0-9._]+$/i.test(localPart) && /[a-z0-9]/i.test(localPart) },
    { text: 'At most one dot (.) and one underscore (_)', ok: dots <= 1 && underscores <= 1 },
    { text: 'No dot or underscore at the beginning or the end', ok: !!localPart && !/^[._]|[._]$/.test(localPart) },
  ];
}

/** A suggestion may come back with its suffix; the field takes the part before the @. */
export const addressLocalPart = (address: string) => address.trim().toLowerCase().replace(/@.*$/, '');
