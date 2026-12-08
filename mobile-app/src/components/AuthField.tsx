import { useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, TextInputProps, View } from 'react-native';
import { auth, colors, spacing, TOUCH_TARGET } from '../theme/tokens';

interface Props extends Omit<TextInputProps, 'placeholder'> {
  /** Shown as the placeholder and used as the accessible name. */
  label: string;
  error?: string;
  /** Adds a Show/Hide toggle and masks the text. */
  password?: boolean;
}

export function AuthField({ label, error, password, ...input }: Props) {
  const [hidden, setHidden] = useState(true);
  return (
    <View style={styles.wrap}>
      <View style={[styles.field, error ? styles.fieldError : null]}>
        <TextInput
          accessibilityLabel={label}
          placeholder={label}
          placeholderTextColor={auth.muted}
          secureTextEntry={password ? hidden : input.secureTextEntry}
          style={styles.input}
          {...input}
        />
        {password ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={hidden ? 'Show password' : 'Hide password'}
            hitSlop={8}
            onPress={() => setHidden((h) => !h)}
          >
            <Text style={styles.toggle}>{hidden ? 'Show' : 'Hide'}</Text>
          </Pressable>
        ) : null}
      </View>
      {error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: spacing.xs },
  field: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: TOUCH_TARGET + 8,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: auth.fieldBorder,
    backgroundColor: auth.field,
    paddingHorizontal: spacing.md,
    gap: spacing.sm,
  },
  fieldError: { borderColor: colors.danger },
  input: { flex: 1, fontSize: 16, color: auth.title, paddingVertical: spacing.sm },
  toggle: { fontSize: 13, fontWeight: '600', color: auth.brand },
  error: { fontSize: 13, color: colors.danger, marginLeft: spacing.sm },
});
