import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation } from '@tanstack/react-query';
import { Link } from 'expo-router';
import { Controller, useForm } from 'react-hook-form';
import { StyleSheet, Text, View } from 'react-native';
import { ApiError } from '../api/client';
import { AuthField } from '../components/AuthField';
import { AuthShell } from '../components/AuthShell';
import { PillButton } from '../components/PillButton';
import { useAuth } from '../features/auth/AuthContext';
import { LoginForm, loginSchema } from '../features/auth/schema';
import { auth, colors, spacing } from '../theme/tokens';

export default function Login() {
  const { signIn, sessionExpired } = useAuth();
  const { control, handleSubmit } = useForm<LoginForm>({
    resolver: zodResolver(loginSchema),
    defaultValues: { tenantCode: '', email: '', password: '' },
  });
  const login = useMutation({ mutationFn: signIn });

  const errorText = login.isError
    ? login.error instanceof ApiError && login.error.status === 0
      ? login.error.message
      : login.error instanceof ApiError && login.error.status === 429
        ? 'Too many attempts. Please wait a minute and try again.'
        : 'Sign in failed. Check your hospital code, email and password.'
    : null;

  return (
    <AuthShell title="Login your account" subtitle="Log in to manage care">
      {sessionExpired ? (
        <Text accessibilityRole="alert" style={styles.notice}>
          Your session has ended. Please sign in again.
        </Text>
      ) : null}
      <Controller
        control={control}
        name="tenantCode"
        render={({ field, fieldState }) => (
          <AuthField
            label="Hospital code (blank for platform admins)"
            autoCapitalize="none"
            autoCorrect={false}
            value={field.value ?? ''}
            onChangeText={field.onChange}
            onBlur={field.onBlur}
            error={fieldState.error?.message}
          />
        )}
      />
      <Controller
        control={control}
        name="email"
        render={({ field, fieldState }) => (
          <AuthField
            label="Email"
            autoCapitalize="none"
            keyboardType="email-address"
            autoComplete="email"
            value={field.value}
            onChangeText={field.onChange}
            onBlur={field.onBlur}
            error={fieldState.error?.message}
          />
        )}
      />
      <Controller
        control={control}
        name="password"
        render={({ field, fieldState }) => (
          <AuthField
            label="Password"
            password
            autoComplete="password"
            value={field.value}
            onChangeText={field.onChange}
            onBlur={field.onBlur}
            onSubmitEditing={handleSubmit((v) => login.mutate(v))}
            error={fieldState.error?.message}
          />
        )}
      />
      {errorText ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {errorText}
        </Text>
      ) : null}
      <PillButton label="Sign In" loading={login.isPending} onPress={handleSubmit((v) => login.mutate(v))} />
      <View style={styles.footer}>
        <Text style={styles.footerText}>Don&apos;t have an account? </Text>
        <Link href="/signup" accessibilityRole="link" style={styles.link}>
          Sign Up
        </Link>
      </View>
    </AuthShell>
  );
}

const styles = StyleSheet.create({
  error: { color: colors.danger, textAlign: 'center' },
  notice: { color: colors.warning, textAlign: 'center' },
  footer: { flexDirection: 'row', justifyContent: 'center', marginTop: spacing.sm },
  footerText: { color: auth.title, fontSize: 14 },
  link: { color: auth.brand, fontSize: 14, fontWeight: '600' },
});
