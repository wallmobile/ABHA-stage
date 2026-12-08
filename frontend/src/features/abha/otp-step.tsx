'use client';

import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/form';
import type { AbhaSession } from './types';

/** OTP entry with the resend countdown the M1 screen requirements ask for. ABDM's own messages are shown as sent. */
export function OtpStep({ session, error, verifying, resending, onVerify, onResend, onCancel, extra, extraValid = true }: {
  session: AbhaSession;
  error: string | null;
  verifying: boolean;
  resending: boolean;
  onVerify: (otp: string) => void;
  onResend: () => void;
  onCancel: () => void;
  extra?: React.ReactNode;
  extraValid?: boolean;
}) {
  const [otp, setOtp] = useState('');
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const wait = Math.max(0, Math.ceil((new Date(session.resendAvailableAt).getTime() - now) / 1000));

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (otp.length === 6 && extraValid) onVerify(otp);
      }}
    >
      {session.message ? <p className="text-sm text-muted">{session.message}</p> : null}
      <Field label="6-digit OTP" htmlFor="otp" error={error ?? undefined}>
        <Input
          id="otp" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={otp} aria-invalid={!!error}
          onChange={(e) => setOtp(e.target.value.replace(/\D/g, ''))}
        />
      </Field>
      {extra}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" loading={verifying} disabled={otp.length !== 6 || !extraValid}>Verify</Button>
        {/* Stays clickable after the last resend so the person is told why, as the requirement asks. */}
        <Button variant="secondary" loading={resending} disabled={wait > 0} onClick={onResend}>
          {wait > 0 ? `Resend OTP in ${wait}s` : 'Resend OTP'}
        </Button>
        <span className="text-xs text-muted">{session.resendsLeft} resend(s) left</span>
        <Button variant="ghost" onClick={onCancel}>Start again</Button>
      </div>
    </form>
  );
}
