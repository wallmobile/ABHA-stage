import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { colors, radius, spacing, TOUCH_TARGET, typography } from '../../theme/tokens';
import {
  beneficiaryConfirmation,
  DECLARATIONS,
  OTHER_DOCUMENT,
  TERMS_AND_CONDITIONS,
  workerConfirmation,
  type ConsentKey,
  type ConsentState,
} from './consent';

function Check({ checked, onToggle, children, strong }: { checked: boolean; onToggle: () => void; children: ReactNode; strong?: boolean }) {
  return (
    <Pressable accessibilityRole="checkbox" accessibilityState={{ checked }} onPress={onToggle} style={styles.row}>
      <View style={[styles.box, checked && styles.boxOn]}>{checked ? <Text style={styles.tick}>✓</Text> : null}</View>
      <Text style={[styles.rowText, strong && { fontWeight: '600' }]}>{children}</Text>
    </Pressable>
  );
}

/** Terms and conditions, the declarations and the two confirmations (CRT_ABHA_102). Wording is NHA's, shown unchanged. */
export function ConsentForm({ value, onChange, workerName, beneficiaryName }: {
  value: ConsentState;
  onChange: (v: ConsentState) => void;
  workerName: string;
  beneficiaryName: string;
}) {
  const toggle = (k: ConsentKey) => onChange({ ...value, [k]: !value[k] });
  const box = (k: ConsentKey, text: string, strong?: boolean) => (
    <Check key={k} checked={value[k]} onToggle={() => toggle(k)} strong={strong}>
      {text}
    </Check>
  );

  return (
    <View style={{ gap: spacing.md }}>
      <View style={styles.card}>
        <Text accessibilityRole="header" style={styles.heading}>Terms and Conditions</Text>
        <Text style={styles.terms}>{TERMS_AND_CONDITIONS}</Text>
        {box('termsAccepted', 'I agree to the terms and conditions above', true)}
      </View>

      <View style={styles.card}>
        <Text accessibilityRole="header" style={styles.heading}>I hereby declare that:</Text>
        {box(DECLARATIONS[0][0], DECLARATIONS[0][1])}
        <Text style={[styles.rowText, { color: colors.textMuted }]}>
          {OTHER_DOCUMENT} <Text style={{ fontStyle: 'italic' }}>Not available in this system.</Text>
        </Text>
        {DECLARATIONS.slice(1).map(([k, t]) => box(k, t))}
        <View style={styles.divider} />
        {box('workerConfirmed', workerConfirmation(workerName))}
        {box('beneficiaryConfirmed', beneficiaryConfirmation(beneficiaryName))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: colors.surface, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, padding: spacing.md, gap: spacing.md },
  heading: { ...typography.heading, color: colors.text },
  terms: { ...typography.caption, color: colors.textMuted, lineHeight: 19 },
  row: { flexDirection: 'row', gap: spacing.sm, alignItems: 'flex-start', minHeight: TOUCH_TARGET },
  rowText: { ...typography.caption, color: colors.text, flex: 1, lineHeight: 19 },
  box: { width: 24, height: 24, borderRadius: radius.sm, borderWidth: 2, borderColor: colors.primary, alignItems: 'center', justifyContent: 'center', marginTop: 1 },
  boxOn: { backgroundColor: colors.primary },
  tick: { color: colors.primaryText, fontWeight: '700', fontSize: 15 },
  divider: { height: 1, backgroundColor: colors.border },
});
