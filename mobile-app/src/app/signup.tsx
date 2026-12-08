import { zodResolver } from '@hookform/resolvers/zod';
import { Link } from 'expo-router';
import { useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { StyleSheet, Text, View } from 'react-native';
import { AuthField } from '../components/AuthField';
import { AuthShell } from '../components/AuthShell';
import { Chips } from '../components/Chips';
import { PillButton } from '../components/PillButton';
import { HOSPITAL_TYPES, SignupForm, signupSchema } from '../features/auth/schema';
import { auth, colors, spacing } from '../theme/tokens';

const STEPS = ['Basic Info', 'Hospital Info', 'Review'] as const;
const STEP_FIELDS: (keyof SignupForm)[][] = [
  ['name', 'email', 'mobile', 'password', 'confirmPassword'],
  ['hospitalName', 'hospitalType', 'registrationNumber', 'address', 'city', 'state'],
  [],
];

function StepIndicator({ current }: { current: number }) {
  return (
    <View style={styles.steps} accessibilityRole="progressbar" accessibilityLabel={`Step ${current + 1} of 3`}>
      {STEPS.map((label, i) => (
        <View key={label} style={styles.step}>
          <View style={[styles.dot, i <= current && styles.dotActive]}>
            <Text style={[styles.dotText, i <= current && styles.dotTextActive]}>{i < current ? '✓' : i + 1}</Text>
          </View>
          <Text style={[styles.stepLabel, i === current && styles.stepLabelActive]}>{label}</Text>
        </View>
      ))}
    </View>
  );
}

export default function Signup() {
  const [step, setStep] = useState(0);
  const [submitted, setSubmitted] = useState(false);
  const { control, handleSubmit, trigger, getValues } = useForm<SignupForm>({
    resolver: zodResolver(signupSchema),
    defaultValues: {
      name: '',
      email: '',
      mobile: '',
      password: '',
      confirmPassword: '',
      hospitalName: '',
      hospitalType: undefined,
      registrationNumber: '',
      address: '',
      city: '',
      state: '',
    },
  });

  const next = async () => {
    // Validate only this step's fields; the resolver still runs the whole schema.
    if (await trigger(STEP_FIELDS[step])) setStep((s) => Math.min(s + 1, STEPS.length - 1));
  };

  const text = (name: keyof SignupForm, label: string, extra: object = {}) => (
    <Controller
      control={control}
      name={name}
      render={({ field, fieldState }) => (
        <AuthField
          label={label}
          value={(field.value as string | undefined) ?? ''}
          onChangeText={field.onChange}
          onBlur={field.onBlur}
          error={fieldState.error?.message}
          {...extra}
        />
      )}
    />
  );

  const title = step === 0 ? 'Create Your Account' : step === 1 ? 'Hospital Details' : 'Review & Create';
  const subtitle =
    step === 0
      ? 'Join us and get started'
      : step === 1
        ? 'Tell us about your hospital / clinic'
        : 'Check your details before continuing';

  const v = getValues();

  return (
    <AuthShell title={title} subtitle={subtitle}>
      <StepIndicator current={step} />

      {step === 0 ? (
        <>
          {text('name', 'Full Name', { autoComplete: 'name' })}
          {text('email', 'Email Address', { autoCapitalize: 'none', keyboardType: 'email-address', autoComplete: 'email' })}
          {text('mobile', 'Mobile Number (optional)', { keyboardType: 'phone-pad', maxLength: 10 })}
          {text('password', 'Create a strong password', { password: true, autoComplete: 'new-password' })}
          {text('confirmPassword', 'Confirm your password', { password: true, autoComplete: 'new-password' })}
        </>
      ) : null}

      {step === 1 ? (
        <>
          {text('hospitalName', 'Hospital / Clinic Name')}
          <Controller
            control={control}
            name="hospitalType"
            render={({ field, fieldState }) => (
              <View style={{ gap: spacing.xs }}>
                <Text style={styles.groupLabel}>Hospital Type</Text>
                <Chips options={HOSPITAL_TYPES} value={field.value ?? null} onChange={field.onChange} />
                {fieldState.error ? (
                  <Text accessibilityRole="alert" style={styles.error}>
                    {fieldState.error.message}
                  </Text>
                ) : null}
              </View>
            )}
          />
          {text('registrationNumber', 'Registration Number (optional)')}
          {text('address', 'Full Address')}
          {text('city', 'City')}
          {text('state', 'State')}
        </>
      ) : null}

      {step === 2 ? (
        <View style={styles.review}>
          {(
            [
              ['Name', v.name],
              ['Email', v.email],
              ['Mobile', v.mobile || '—'],
              ['Hospital', v.hospitalName],
              ['Type', HOSPITAL_TYPES.find((t) => t.value === v.hospitalType)?.label ?? '—'],
              ['Registration no.', v.registrationNumber || '—'],
              ['Address', `${v.address}, ${v.city}, ${v.state}`],
            ] as const
          ).map(([k, val]) => (
            <View key={k} style={styles.reviewRow}>
              <Text style={styles.reviewKey}>{k}</Text>
              <Text style={styles.reviewVal}>{val}</Text>
            </View>
          ))}
        </View>
      ) : null}

      {submitted ? (
        <Text accessibilityRole="alert" style={styles.notice}>
          Self sign-up is not enabled yet. Hospital accounts are created by the platform team; your details were not
          sent anywhere.
        </Text>
      ) : null}

      {/* The API has no self-registration endpoint, so the final step explains instead of faking an account. */}
      {step < STEPS.length - 1 ? (
        <PillButton label="Next" onPress={() => void next()} />
      ) : (
        <PillButton label="Create Account" onPress={handleSubmit(() => setSubmitted(true))} />
      )}
      {step > 0 ? (
        <Text accessibilityRole="button" onPress={() => setStep((s) => s - 1)} style={[styles.link, styles.back]}>
          Back
        </Text>
      ) : null}

      <View style={styles.footer}>
        <Text style={styles.footerText}>Already have an account? </Text>
        <Link href="/login" accessibilityRole="link" style={styles.link}>
          Sign In
        </Link>
      </View>
    </AuthShell>
  );
}

const styles = StyleSheet.create({
  steps: { flexDirection: 'row', justifyContent: 'space-between', marginBottom: spacing.xs },
  step: { flex: 1, alignItems: 'center', gap: spacing.xs },
  dot: {
    width: 30,
    height: 30,
    borderRadius: 15,
    borderWidth: 1,
    borderColor: auth.fieldBorder,
    backgroundColor: auth.field,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dotActive: { backgroundColor: auth.brand, borderColor: auth.brand },
  dotText: { fontSize: 13, fontWeight: '600', color: auth.muted },
  dotTextActive: { color: '#FFFFFF' },
  stepLabel: { fontSize: 11, color: auth.muted },
  stepLabelActive: { color: auth.brand, fontWeight: '600' },
  groupLabel: { fontSize: 13, color: auth.muted, marginLeft: spacing.sm },
  error: { fontSize: 13, color: colors.danger, marginLeft: spacing.sm },
  review: { backgroundColor: auth.field, borderRadius: 16, padding: spacing.md, gap: spacing.sm },
  reviewRow: { flexDirection: 'row', gap: spacing.md },
  reviewKey: { width: 110, fontSize: 13, color: auth.muted },
  reviewVal: { flex: 1, fontSize: 14, color: auth.title },
  notice: { color: auth.muted, textAlign: 'center', fontSize: 14 },
  footer: { flexDirection: 'row', justifyContent: 'center', marginTop: spacing.sm },
  footerText: { color: auth.title, fontSize: 14 },
  link: { color: auth.brand, fontSize: 14, fontWeight: '600' },
  back: { textAlign: 'center' },
});
