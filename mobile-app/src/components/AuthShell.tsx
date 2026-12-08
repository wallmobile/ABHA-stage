import { ReactNode } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import { auth, spacing } from '../theme/tokens';

interface Props {
  title: string;
  subtitle: string;
  children: ReactNode;
}

/** Brand mark: a navy disc with a bright crescent cut-out, drawn from plain Views. */
function LogoMark() {
  return (
    <View accessibilityRole="image" accessibilityLabel="Hospital Platform logo" style={styles.logo}>
      <View style={styles.logoBite} />
    </View>
  );
}

export function AuthShell({ title, subtitle, children }: Props) {
  return (
    <KeyboardAvoidingView style={styles.root} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
        <View style={styles.card}>
          <LogoMark />
          <Text accessibilityRole="header" style={styles.title}>
            {title}
          </Text>
          <Text style={styles.subtitle}>{subtitle}</Text>
          <View style={styles.body}>{children}</View>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: auth.screen },
  scroll: { flexGrow: 1, justifyContent: 'center', alignItems: 'center', padding: spacing.lg },
  card: { width: '100%', maxWidth: 440, alignItems: 'center' },
  logo: {
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: auth.brandNavy,
    overflow: 'hidden',
    marginBottom: spacing.md,
  },
  logoBite: {
    position: 'absolute',
    top: 8,
    right: 6,
    width: 26,
    height: 26,
    borderRadius: 13,
    backgroundColor: auth.screen,
  },
  title: { fontSize: 26, fontWeight: '700', color: auth.title, textAlign: 'center' },
  subtitle: { fontSize: 14, color: auth.muted, marginTop: spacing.xs, textAlign: 'center' },
  body: { width: '100%', gap: spacing.md, marginTop: spacing.lg },
});
