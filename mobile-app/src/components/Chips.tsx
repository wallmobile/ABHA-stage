import { Pressable, Text, View } from 'react-native';
import { colors, radius, spacing } from '../theme/tokens';

interface Props<T extends string> {
  options: readonly { value: T; label: string }[];
  value: T | null;
  onChange: (v: T) => void;
}

/** Single-choice selector with 44pt touch targets. */
export function Chips<T extends string>({ options, value, onChange }: Props<T>) {
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
      {options.map((o) => {
        const selected = o.value === value;
        return (
          <Pressable
            key={o.value}
            accessibilityRole="radio"
            accessibilityState={{ selected }}
            onPress={() => onChange(o.value)}
            style={{
              minHeight: 44,
              justifyContent: 'center',
              paddingHorizontal: spacing.md,
              borderRadius: radius.md,
              borderWidth: 1,
              borderColor: selected ? colors.primary : colors.border,
              backgroundColor: selected ? colors.primary : colors.surface,
            }}
          >
            <Text style={{ color: selected ? colors.primaryText : colors.text }}>{o.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}
