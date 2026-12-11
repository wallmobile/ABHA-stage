import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { Button } from '../../components/Button';
import { Card, ErrorBanner, Heading, Muted } from '../../components/Screen';
import { TextField } from '../../components/TextField';
import { abhaApi } from './api';
import { digitsOnly, isValidMobile, isValidOtp, MOBILE_INVALID_MESSAGE } from './rules';
import type { AbhaSession } from './types';
import { useCountdown } from './useCountdown';

/** A communication mobile that could not be matched with the Aadhaar one must be verified by its own OTP. */
export function MobileStep({ session, onVerified }: { session: AbhaSession; onVerified: (s: AbhaSession) => void }) {
  const [mobile, setMobile] = useState(session.pendingMobile ?? '');
  const [otp, setOtp] = useState('');
  const [sent, setSent] = useState<{ mobile: string; resendsLeft: number; resendAvailableAt: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const wait = useCountdown(sent?.resendAvailableAt);

  const send = useMutation({
    mutationFn: () => abhaApi.sendMobileOtp(session.id, mobile),
    onSuccess: (r) => {
      setError(null);
      setSent({ mobile, resendsLeft: r.resendsLeft, resendAvailableAt: r.resendAvailableAt });
    },
    onError: (e) => setError(e.message),
  });
  const confirm = useMutation({
    mutationFn: () => abhaApi.verifyMobileOtp(session.id, sent!.mobile, otp),
    onSuccess: (s) => {
      setError(null);
      onVerified(s);
    },
    onError: (e) => setError(e.message),
  });

  const sameNumber = sent?.mobile === mobile;
  return (
    <>
      <Heading>Verify the communication mobile</Heading>
      <Card>
        <Muted>
          This number could not be confirmed as the Aadhaar-linked mobile, so it needs its own OTP. The ABHA address and card open after it is
          verified.
        </Muted>
        {session.profile?.abhaNumber ? <Muted>ABHA number {session.profile.abhaNumber} has already been created. Do not create it again.</Muted> : null}
      </Card>

      <TextField
        label="Mobile (10 digits)"
        value={mobile}
        onChangeText={(t) => setMobile(digitsOnly(t))}
        error={mobile && !isValidMobile(mobile) ? MOBILE_INVALID_MESSAGE : undefined}
        keyboardType="number-pad"
        maxLength={10}
      />
      <Button
        label={sent && sameNumber ? (wait > 0 ? `Resend OTP in ${wait}s` : 'Resend OTP') : 'Send OTP'}
        variant="secondary"
        disabled={!isValidMobile(mobile) || (sameNumber && wait > 0)}
        loading={send.isPending}
        onPress={() => send.mutate()}
      />
      {sent ? <Muted>{sent.resendsLeft} resend(s) left</Muted> : null}

      {sent ? (
        <>
          <TextField
            label={`OTP sent to ${sent.mobile}`}
            value={otp}
            onChangeText={(t) => setOtp(digitsOnly(t))}
            keyboardType="number-pad"
            autoComplete="one-time-code"
            maxLength={6}
          />
          <Button label="Verify mobile" disabled={!isValidOtp(otp)} loading={confirm.isPending} onPress={() => confirm.mutate()} />
        </>
      ) : null}
      {error ? <ErrorBanner message={error} /> : null}
    </>
  );
}
