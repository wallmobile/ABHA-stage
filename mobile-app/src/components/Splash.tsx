import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { auth, spacing } from '../theme/tokens';

/** Branded loading screen shown while the stored session is being restored. */
export function Splash() {
  return (
    <View accessibilityLabel="Restoring session" style={styles.root}>
      <View style={styles.logo}>
        <View style={styles.bite} />
      </View>
      <Text accessibilityRole="header" style={styles.title}>
        Hospital Platform
      </Text>
      <Text style={styles.tagline}>Better care. Healthier communities.</Text>
      <ActivityIndicator color="#FFFFFF" style={{ marginTop: spacing.xl }} />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: auth.brand, alignItems: 'center', justifyContent: 'center', padding: spacing.lg },
  logo: { width: 96, height: 96, borderRadius: 48, backgroundColor: '#FFFFFF', overflow: 'hidden' },
  bite: { position: 'absolute', top: 14, right: 10, width: 44, height: 44, borderRadius: 22, backgroundColor: auth.brand },
  title: { color: '#FFFFFF', fontSize: 30, fontWeight: '800', marginTop: spacing.lg },
  tagline: { color: '#DBEAFE', fontSize: 14, marginTop: spacing.xs },
});
