import { useQuery } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { Pressable, Text } from 'react-native';
import { apiFetch } from '../../api/client';
import { Button } from '../../components/Button';
import { Card, Empty, ErrorBanner, Loading, Muted, Screen } from '../../components/Screen';
import { TextField } from '../../components/TextField';
import { useAuth } from '../../features/auth/AuthContext';
import type { PatientSummary } from '../../features/patients/schema';
import { colors, typography } from '../../theme/tokens';
import { calendarDate } from '../../features/appointments/time';

function useDebounced<T>(value: T, ms = 350): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

export default function Patients() {
  const router = useRouter();
  const { can } = useAuth();
  const params = useLocalSearchParams<{ q?: string }>();
  const [text, setText] = useState(typeof params.q === 'string' ? params.q : '');
  const term = useDebounced(text.trim());
  const tooShort = term.length === 1;

  const results = useQuery({
    queryKey: ['patients', term],
    enabled: !tooShort,
    queryFn: ({ signal }) =>
      apiFetch<{ items: PatientSummary[]; total: number }>(`/api/v1/patients?pageSize=30${term ? `&q=${encodeURIComponent(term)}` : ''}`, { signal }),
  });

  return (
    <Screen>
      <TextField
        label="Search by UHID, phone or name"
        value={text}
        onChangeText={setText}
        autoCapitalize="none"
        autoCorrect={false}
        returnKeyType="search"
      />
      {can('patient:register') ? <Button label="Register new patient" onPress={() => router.push('/patients/new')} /> : null}

      {tooShort ? <Muted>Type at least 2 characters.</Muted> : null}
      {results.isPending && !tooShort ? <Loading label="Searching patients" /> : null}
      {results.isError ? <ErrorBanner message={results.error.message} onRetry={() => results.refetch()} /> : null}
      {results.data && results.data.items.length === 0 ? <Empty>No patients found.</Empty> : null}
      {results.data?.items.map((p) => (
        <Pressable key={p.id} accessibilityRole="button" onPress={() => router.push({ pathname: '/patients/[id]', params: { id: p.id } })}>
          <Card>
            <Text style={{ ...typography.heading, color: colors.text }}>{p.fullName}</Text>
            <Muted>
              {p.uhid} · {p.gender} · DOB {calendarDate(p.dateOfBirth)}
            </Muted>
          </Card>
        </Pressable>
      ))}
      {results.data && results.data.total > results.data.items.length ? (
        <Muted>Showing the first {results.data.items.length} of {results.data.total}. Refine your search.</Muted>
      ) : null}
    </Screen>
  );
}
