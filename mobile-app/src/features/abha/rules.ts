/** Same patterns as the backend (backend/src/abdm/abha.controller.ts). The server checks them again. */
export const isValidOtp = (v: string): boolean => /^\d{6}$/.test(v);
export const isValidMobile = (v: string): boolean => /^[6-9]\d{9}$/.test(v);
export const MOBILE_INVALID_MESSAGE = 'Enter a valid 10-digit mobile number';

export const digitsOnly = (v: string): string => v.replace(/\D/g, '');

/** Whole seconds left until an ISO time, never below zero. */
export const secondsUntil = (iso: string, now: number = Date.now()): number => Math.max(0, Math.ceil((new Date(iso).getTime() - now) / 1000));

/**
 * CRT_ABHA_112: the ABHA address rules, each met or not. Same wording as the web desk
 * (frontend/src/features/abha/address-rules.ts); the server checks the same rules again.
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
export const addressLocalPart = (address: string): string => address.trim().toLowerCase().replace(/@.*$/, '');
