import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { Pressable, Text, View } from 'react-native';
import { ApiError, apiFetch } from '../../api/client';
import { Button } from '../../components/Button';
import { Card, ErrorBanner, Heading, Muted, Screen } from '../../components/Screen';
import { TextField } from '../../components/TextField';
import { useAuth } from '../../features/auth/AuthContext';
import { GENDERS, RegisterPatientForm, registerPatientSchema, type PatientSummary } from '../../features/patients/schema';
import { colors, radius, spacing } from '../../theme/tokens';
import { calendarDate } from '../../features/appointments/time';

export default function NewPatient() {
  const router = useRouter();
  const qc = useQueryClient();
  const { facility } = useAuth();
  const [duplicates, setDuplicates] = useState<PatientSummary[] | null>(null);

  const { control, handleSubmit, getValues } = useForm<RegisterPatientForm>({
    resolver: zodResolver(registerPatientSchema),
    defaultValues: { fullName: '', dateOfBirth: '', gender: 'UNDISCLOSED', phone: '', email: '', address: '' },
  });

  const register = useMutation({
    mutationFn: (v: RegisterPatientForm & { confirmDuplicate?: boolean }) =>
      apiFetch<{ id: string }>('/api/v1/patients', {
        method: 'POST',
        body: { ...v, email: v.email || undefined, address: v.address || undefined, facilityId: facility?.id },
      }),
    onSuccess: async (p) => {
      await qc.invalidateQueries({ queryKey: ['patients'] });
      router.replace({ pathname: '/patients/[id]', params: { id: p.id } });
    },
    onError: (e) => {
      if (e instanceof ApiError && e.code === 'POSSIBLE_DUPLICATE') setDuplicates(e.details as PatientSummary[]);
    },
  });

  const submit = handleSubmit((v) => {
    setDuplicates(null);
    register.mutate(v);
  });

  const showError = register.isError && !(register.error instanceof ApiError && register.error.code === 'POSSIBLE_DUPLICATE');

  return (
    <Screen>
      {(['fullName', 'dateOfBirth', 'phone', 'email', 'address'] as const).map((name) => (
        <Controller
          key={name}
          control={control}
          name={name}
          render={({ field, fieldState }) => (
            <TextField
              label={
                { fullName: 'Full name', dateOfBirth: 'Date of birth (YYYY-MM-DD)', phone: 'Phone', email: 'Email (optional)', address: 'Address (optional)' }[name]
              }
              value={field.value ?? ''}
              onChangeText={field.onChange}
              onBlur={field.onBlur}
              error={fieldState.error?.message}
              keyboardType={name === 'phone' ? 'phone-pad' : name === 'email' ? 'email-address' : name === 'dateOfBirth' ? 'numbers-and-punctuation' : 'default'}
              autoCapitalize={name === 'email' ? 'none' : name === 'fullName' ? 'words' : 'sentences'}
            />
          )}
        />
      ))}

      <Muted>Gender</Muted>
      <Controller
        control={control}
        name="gender"
        render={({ field }) => (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
            {GENDERS.map((g) => (
              <Pressable
                key={g}
                accessibilityRole="radio"
                accessibilityState={{ selected: field.value === g }}
                onPress={() => field.onChange(g)}
                style={{
                  paddingVertical: spacing.sm,
                  paddingHorizontal: spacing.md,
                  borderRadius: radius.md,
                  borderWidth: 1,
                  borderColor: field.value === g ? colors.primary : colors.border,
                  backgroundColor: field.value === g ? colors.primary : colors.surface,
                }}
              >
                <Text style={{ color: field.value === g ? colors.primaryText : colors.text }}>{g.charAt(0) + g.slice(1).toLowerCase()}</Text>
              </Pressable>
            ))}
          </View>
        )}
      />

      {duplicates ? (
        <Card>
          <Heading>Possible duplicate</Heading>
          <Muted>These patients look similar. Open one if it is the same person; otherwise register anyway.</Muted>
          {duplicates.map((d) => (
            <Pressable key={d.id} onPress={() => router.replace({ pathname: '/patients/[id]', params: { id: d.id } })}>
              <Text style={{ color: colors.primary }}>
                {d.fullName} · {d.uhid} · DOB {calendarDate(d.dateOfBirth)} · {d.phone}
              </Text>
            </Pressable>
          ))}
          <Button
            label="Register anyway"
            variant="secondary"
            loading={register.isPending}
            onPress={() => register.mutate({ ...getValues(), confirmDuplicate: true })}
          />
        </Card>
      ) : null}

      {showError ? <ErrorBanner message={register.error?.message ?? 'Registration failed'} /> : null}
      <Button label="Register patient" loading={register.isPending} onPress={submit} />
    </Screen>
  );
}
