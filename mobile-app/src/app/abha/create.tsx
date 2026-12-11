import { useMutation } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Button } from '../../components/Button';
import { Card, ErrorBanner, Heading, Muted, Screen } from '../../components/Screen';
import { useAuth } from '../../features/auth/AuthContext';
import { abhaApi } from '../../features/abha/api';
import { AddressStep } from '../../features/abha/AddressStep';
import { ConsentStage } from '../../features/abha/ConsentStage';
import { MobileStep } from '../../features/abha/MobileStep';
import { OtpStep } from '../../features/abha/OtpStep';
import { ResultStep } from '../../features/abha/ResultStep';
import type { AbhaSession } from '../../features/abha/types';

/** Create an ABHA with Aadhaar OTP: consent, OTP, communication mobile when needed, ABHA address, result. */
export default function CreateAbha() {
  const router = useRouter();
  const { me, facility, can } = useAuth();
  const [session, setSession] = useState<AbhaSession | null>(null);
  // Held in memory only, for resending the OTP; dropped as soon as the ABHA exists.
  const [aadhaar, setAadhaar] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [changingAddress, setChangingAddress] = useState(false);

  const reset = () => {
    setSession(null);
    setAadhaar('');
    setError(null);
    setChangingAddress(false);
  };
  const onSession = (s: AbhaSession) => {
    setError(null);
    setSession(s);
    if (s.status === 'VERIFIED') setAadhaar('');
  };
  const onError = (e: Error) => {
    setError(e.message);
    // Refresh, so an expired or failed request is shown as such.
    if (session) void abhaApi.session(session.id).then(setSession).catch(() => undefined);
  };

  const verify = useMutation({
    mutationFn: (v: { otp: string; mobile: string }) => abhaApi.verifyOtp(session!.id, v.otp, v.mobile),
    onSuccess: onSession,
    onError,
  });
  const resend = useMutation({ mutationFn: () => abhaApi.resend(session!.id, aadhaar), onSuccess: onSession, onError });

  if (!can('abha:manage')) {
    return (
      <Screen>
        <ErrorBanner message="You do not have permission to create an ABHA." />
      </Screen>
    );
  }
  if (!facility) {
    return (
      <Screen>
        <ErrorBanner message="Choose the facility you are working at on the home screen first." />
      </Screen>
    );
  }

  if (!session) {
    return (
      <Screen>
        <ConsentStage
          facilityId={facility.id}
          workerName={me?.fullName ?? ''}
          onStarted={(s, a) => {
            setAadhaar(a);
            onSession(s);
          }}
        />
      </Screen>
    );
  }

  if (session.status === 'EXPIRED' || session.status === 'FAILED') {
    return (
      <Screen>
        <Card>
          <Heading>{session.status === 'EXPIRED' ? 'Expired' : 'Failed'}</Heading>
          <Muted>{error ?? 'This request can no longer be used.'}</Muted>
        </Card>
        <Button label="Start again" variant="secondary" onPress={reset} />
      </Screen>
    );
  }

  if (session.status === 'PENDING') {
    return (
      <Screen>
        <OtpStep
          key={session.id}
          session={session}
          error={error}
          verifying={verify.isPending}
          resending={resend.isPending}
          onVerify={(otp, mobile) => verify.mutate({ otp, mobile })}
          onResend={() => resend.mutate()}
          onRestart={reset}
        />
      </Screen>
    );
  }

  // VERIFIED: the ABHA exists.
  if (session.mobileVerificationRequired) {
    return (
      <Screen>
        <MobileStep session={session} onVerified={onSession} />
      </Screen>
    );
  }
  if (changingAddress) {
    return (
      <Screen>
        <AddressStep
          session={session}
          onCreated={(s) => {
            onSession(s);
            setChangingAddress(false);
          }}
          onCancel={() => setChangingAddress(false)}
        />
      </Screen>
    );
  }
  return (
    <Screen>
      <ResultStep session={session} onChangeAddress={() => setChangingAddress(true)} onDone={() => router.back()} />
    </Screen>
  );
}
