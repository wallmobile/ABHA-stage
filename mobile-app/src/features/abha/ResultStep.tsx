import { Text, View } from 'react-native';
import { Button } from '../../components/Button';
import { Card, Heading, Muted } from '../../components/Screen';
import { colors, spacing } from '../../theme/tokens';
import type { AbhaSession } from './types';

/** The ABHA that was created. Card, QR and linking to a patient record are not on this screen yet. */
export function ResultStep({ session, onChangeAddress, onDone }: { session: AbhaSession; onChangeAddress: () => void; onDone: () => void }) {
  const p = session.profile;
  const rows: [string, string | null | undefined][] = [
    ['ABHA number', p?.abhaNumber],
    ['ABHA address', p?.abhaAddress],
    ['Name', p?.fullName],
    ['Gender', p?.gender],
    ['Date of birth', p?.dateOfBirth ?? (p?.yearOfBirth ? `${p.yearOfBirth} (year only)` : null)],
    ['Mobile', p?.mobile],
    ['Address', [p?.address, p?.districtName, p?.stateName, p?.pincode].filter(Boolean).join(', ') || null],
    ['Transaction reference', session.transactionReference],
  ];
  return (
    <>
      <Heading>{session.isNew === false ? 'ABHA already existed' : 'ABHA created'}</Heading>
      {session.message ? <Muted>{session.message}</Muted> : null}
      {session.simulated ? <Muted>Simulated: no request has left the server.</Muted> : null}
      <Card>
        {rows.map(([label, value]) => (
          <View key={label} style={{ gap: 2, marginBottom: spacing.xs }}>
            <Text style={{ fontSize: 12, color: colors.textMuted }}>{label}</Text>
            <Text style={{ fontSize: 16, fontWeight: '600', color: colors.text }}>{value ?? 'Not provided'}</Text>
          </View>
        ))}
      </Card>
      <Button label="Choose a different ABHA address" variant="secondary" onPress={onChangeAddress} />
      <Button label="Done" onPress={onDone} />
    </>
  );
}
