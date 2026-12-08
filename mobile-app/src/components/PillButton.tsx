import { ActivityIndicator, Pressable, StyleSheet, Text } from 'react-native';
import { auth, TOUCH_TARGET } from '../theme/tokens';

interface Props {
  label: string;
  onPress: () => void;
  loading?: boolean;
  disabled?: boolean;
}

export function PillButton({ label, onPress, loading, disabled }: Props) {
  const inactive = disabled || loading;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: !!inactive, busy: !!loading }}
      disabled={inactive}
      onPress={onPress}
      style={[styles.base, inactive && styles.inactive]}
    >
      {loading ? <ActivityIndicator color="#FFFFFF" /> : <Text style={styles.label}>{label}</Text>}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  base: {
    minHeight: TOUCH_TARGET + 8,
    borderRadius: 999,
    backgroundColor: auth.brand,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: auth.brand,
    shadowOpacity: 0.25,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 4 },
    elevation: 3,
  },
  inactive: { opacity: 0.6 },
  label: { color: '#FFFFFF', fontSize: 16, fontWeight: '600' },
});
