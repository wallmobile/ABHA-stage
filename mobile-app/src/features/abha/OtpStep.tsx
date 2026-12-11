import { useState } from 'react';
import { View } from 'react-native';
import { Button } from '../../components/Button';
import { ErrorBanner, Heading, Muted } from '../../components/Screen';
import { TextField } from '../../components/TextField';
import { spacing } from '../../theme/tokens';
import { digitsOnly, isValidMobile, isValidOtp, MOBILE_INVALID_MESSAGE } from './rules';
import type { AbhaSession } from './types';
import { useCountdown } from './useCountdown';

/** Step 2: the Aadhaar OTP and the communication mobile, with the resend countdown the M1 screen requirements ask for. */
export function OtpStep({ session, error, verifying, resending, onVerify, onResend, onRestart }: {
  session: AbhaSession;
  error: string | null;
  verifying: boolean;
  resending: boolean;
  onVerify: (otp: string, mobile: string) => void;
  onResend: () => void;
  onRestart: () => void;
}) {
  const [otp, setOtp] = useState('');
  const [mobile, setMobile] = useState('');
  const wait = useCountdown(session.resendAvailableAt);
  const mobileError = mobile && !isValidMobile(mobile) ? MOBILE_INVALID_MESSAGE : undefined;
  const ready = isValidOtp(otp) && isValidMobile(mobile);

  return (
    <>
      <Heading>Enter the OTP</Heading>
      {session.message ? <Muted>{session.message}</Muted> : null}
      {session.simulated ? <Muted>Simulated: no request has left the server (test OTP 123456).</Muted> : null}

      <TextField
        label="6-digit OTP"
        value={otp}
        onChangeText={(t) => setOtp(digitsOnly(t))}
        keyboardType="number-pad"
        autoComplete="one-time-code"
        maxLength={6}
      />
      <TextField
        label="Communication mobile (10 digits)"
        value={mobile}
        onChangeText={(t) => setMobile(digitsOnly(t))}
        error={mobileError}
        keyboardType="number-pad"
        maxLength={10}
      />

      {error ? <ErrorBanner message={error} /> : null}
      <Button label="Verify" disabled={!ready} loading={verifying} onPress={() => onVerify(otp, mobile)} />
      <View style={{ gap: spacing.sm }}>
        {/* Stays pressable after the last resend so the person is told why, as the requirement asks. */}
        <Button
          label={wait > 0 ? `Resend OTP in ${wait}s` : 'Resend OTP'}
          variant="secondary"
          disabled={wait > 0}
          loading={resending}
          onPress={onResend}
        />
        <Muted>{session.resendsLeft} resend(s) left</Muted>
        <Button label="Start again" variant="secondary" onPress={onRestart} />
      </View>
    </>
  );
}
