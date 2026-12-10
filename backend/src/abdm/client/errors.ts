import { HttpException } from '@nestjs/common';

export type AbdmFailure = 'OTP_INVALID' | 'TXN_EXPIRED' | 'NOT_FOUND' | 'REJECTED' | 'RATE_LIMITED' | 'UNAVAILABLE' | 'TIMEOUT';

// 401 is deliberately never used: to our clients it would mean "your own session ended".
const STATUS: Record<AbdmFailure, number> = {
  OTP_INVALID: 422, TXN_EXPIRED: 410, NOT_FOUND: 404, REJECTED: 422, RATE_LIMITED: 429, UNAVAILABLE: 502, TIMEOUT: 504,
};

export class AbdmException extends HttpException {
  constructor(readonly kind: AbdmFailure, message: string, readonly abdmCode?: string, readonly upstreamStatus?: number) {
    super({ message, code: `ABDM_${kind}` }, STATUS[kind]);
  }
}

/**
 * Turns an ABDM error response into our error. ABDM's own message is passed through unchanged, as the M1
 * screen requirements ask. Shapes seen in the published material: {code,message}, {error:{code,message}},
 * and field errors such as {"loginId":"LoginId is invalid"}.
 */
export function toAbdmException(status: number, body: unknown): AbdmException {
  const e = classify(status, body);
  return new AbdmException(e.kind, e.message, e.abdmCode, status);
}

function classify(status: number, body: unknown): AbdmException {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const inner = (b.error && typeof b.error === 'object' ? b.error : b) as Record<string, unknown>;
  const code = typeof inner.code === 'string' ? inner.code.replace(/:\s*$/, '').trim() : undefined;
  const field = Object.entries(b).find(([k, v]) => !['timestamp', 'code', 'message', 'description'].includes(k) && typeof v === 'string');
  const message =
    (typeof inner.message === 'string' && inner.message) || (field?.[1] as string | undefined) || `ABDM request failed (${status})`;

  if (status === 429 || code === 'ABDM-1022' || code === 'ABDM-1027') return new AbdmException('RATE_LIMITED', message, code);
  // Gateway credential problems are our configuration fault, not something the receptionist can fix.
  if (code === '900901' || code === '900902') return new AbdmException('UNAVAILABLE', 'ABDM rejected the integration credentials', code);
  if (status >= 500) return new AbdmException('UNAVAILABLE', 'ABDM service is unavailable. Please try again later.', code);
  if (code === 'ABDM-1017' || /transaction/i.test(message)) return new AbdmException('TXN_EXPIRED', message, code);
  if (status === 404 || code === 'ABDM-1114' || code === 'ABDM-1211') return new AbdmException('NOT_FOUND', message, code);
  // ABDM-1204 is the published code for a wrong Aadhaar OTP: the person retries on the same transaction (CRT_ABHA_107).
  if (code === 'ABDM-1204' || /otp/i.test(message) || field?.[0] === 'otpValue') return new AbdmException('OTP_INVALID', message, code);
  return new AbdmException('REJECTED', message, code);
}
