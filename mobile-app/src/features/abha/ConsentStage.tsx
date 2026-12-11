import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { Button } from '../../components/Button';
import { ErrorBanner, Heading, Muted } from '../../components/Screen';
import { TextField } from '../../components/TextField';
import { colors, spacing } from '../../theme/tokens';
import { abhaApi } from './api';
import { aadhaarError, allAccepted, EMPTY_CONSENT, isValidAadhaar, type ConsentState } from './consent';
import { ConsentForm } from './ConsentForm';
import type { AbhaSession } from './types';

/** Step 1: consent (CRT_ABHA_102), then the Aadhaar number. Nothing is sent until everything is accepted. */
export function ConsentStage({ facilityId, workerName, onStarted }: {
  facilityId: string;
  workerName: string;
  /** The Aadhaar number is handed up only so the OTP can be resent; the screen drops it once the ABHA exists. */
  onStarted: (session: AbhaSession, aadhaar: string) => void;
}) {
  const [consent, setConsent] = useState<ConsentState>(EMPTY_CONSENT);
  const [beneficiary, setBeneficiary] = useState('');
  const [aadhaar, setAadhaar] = useState('');
  const [showAadhaar, setShowAadhaar] = useState(false);

  const start = useMutation({
    mutationFn: () => abhaApi.start({ facilityId, aadhaar, consent, beneficiaryName: beneficiary }),
    onSuccess: (s) => onStarted(s, aadhaar),
  });

  const ready = allAccepted(consent) && isValidAadhaar(aadhaar);
  return (
    <>
      <Heading>Create ABHA with Aadhaar</Heading>
      <Muted>Read the terms to the person, then collect their agreement before entering the Aadhaar number.</Muted>

      <TextField label="Beneficiary name" value={beneficiary} onChangeText={setBeneficiary} autoCapitalize="words" />

      <ConsentForm value={consent} onChange={setConsent} workerName={workerName} beneficiaryName={beneficiary} />

      <View style={{ gap: spacing.xs }}>
        <TextField
          label="Aadhaar number"
          value={aadhaar}
          onChangeText={(t) => setAadhaar(t.replace(/\s/g, ''))}
          error={aadhaarError(aadhaar)}
          keyboardType="number-pad"
          secureTextEntry={!showAadhaar}
          autoComplete="off"
          importantForAutofill="no"
          maxLength={12}
        />
        <Pressable accessibilityRole="button" onPress={() => setShowAadhaar((s) => !s)}>
          <Text style={{ color: colors.primary }}>{showAadhaar ? 'Hide' : 'Show'} Aadhaar number</Text>
        </Pressable>
      </View>

      {start.isError ? <ErrorBanner message={start.error.message} /> : null}
      {!allAccepted(consent) ? <Muted>Accept the terms, every declaration and both confirmations to continue.</Muted> : null}
      <Button label="Send OTP" disabled={!ready} loading={start.isPending} onPress={() => start.mutate()} />
    </>
  );
}
