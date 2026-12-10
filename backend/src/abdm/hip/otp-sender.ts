import { Injectable } from '@nestjs/common';

/**
 * Sends the OTP for user-initiated linking to the patient's mobile. ABDM does not send it: the HIP must.
 * No SMS provider is integrated yet, so outside mock mode this is "not configured" and linking by the patient
 * is answered with that reason rather than pretending an SMS went out.
 */
export const OTP_SENDER = Symbol('OTP_SENDER');

export interface OtpSender {
  readonly configured: boolean;
  /** Why OTPs cannot be sent, when not configured. */
  readonly reason?: string;
  send(mobile10: string, message: string): Promise<void>;
}

@Injectable()
export class UnconfiguredOtpSender implements OtpSender {
  readonly configured = false;
  readonly reason = 'No SMS provider is configured to send the linking OTP';
  send(): Promise<void> {
    return Promise.reject(new Error('OtpSenderNotConfigured'));
  }
}

/** Mock mode only: keeps messages in memory for tests and the simulator. Never logs them. */
@Injectable()
export class SimulatedOtpSender implements OtpSender {
  readonly configured = true;
  readonly sent: { to: string; message: string }[] = [];
  send(to: string, message: string) {
    this.sent.push({ to, message });
    return Promise.resolve();
  }
}
