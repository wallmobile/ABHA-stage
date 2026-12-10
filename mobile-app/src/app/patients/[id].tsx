import { useQuery } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Text } from 'react-native';
import { apiFetch } from '../../api/client';
import { Button } from '../../components/Button';
import { Card, Empty, ErrorBanner, Heading, Loading, Muted, Screen } from '../../components/Screen';
import { useAuth } from '../../features/auth/AuthContext';
import { calendarDate, formatTime } from '../../features/appointments/time';
import type { PatientDetail } from '../../features/patients/schema';
import { colors } from '../../theme/tokens';

interface Appt {
  id: string;
  startsAt: string;
  status: string;
  doctor: { fullName: string };
  tokenNumber: number | null;
}

export default function PatientScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const { can, facility } = useAuth();

  const patient = useQuery({
    queryKey: ['patient', id],
    queryFn: ({ signal }) => apiFetch<PatientDetail>(`/api/v1/patients/${id}`, { signal }),
  });
  const appts = useQuery({
    queryKey: ['patient-appointments', id],
    enabled: can('appointment:read'),
    queryFn: ({ signal }) =>
      apiFetch<{ items: Appt[] }>(`/api/v1/appointments?patientId=${id}&pageSize=20`, { signal }),
  });

  if (patient.isPending) return <Loading label="Loading patient" />;
  if (patient.isError) {
    return (
      <Screen>
        <ErrorBanner message={patient.error.message} onRetry={() => patient.refetch()} />
      </Screen>
    );
  }
  const p = patient.data;
  const tz = facility?.timezone ?? 'Asia/Kolkata';

  return (
    <Screen>
      <Heading>{p.fullName}</Heading>
      <Card>
        <Text style={{ color: colors.text }}>UHID: {p.uhid}</Text>
        <Text style={{ color: colors.text }}>DOB: {calendarDate(p.dateOfBirth)}</Text>
        <Text style={{ color: colors.text }}>Gender: {p.gender}</Text>
        <Text style={{ color: colors.text }}>Phone: {p.phone}</Text>
        {p.email ? <Text style={{ color: colors.text }}>Email: {p.email}</Text> : null}
        {p.address ? <Text style={{ color: colors.text }}>Address: {p.address}</Text> : null}
      </Card>

      {can('invoice:manage') && facility ? (
        <Button label="New invoice" variant="secondary" onPress={() => router.push({ pathname: '/billing/new', params: { patientId: p.id } })} />
      ) : null}

      {can('appointment:manage') && facility ? (
        <Button label="Book appointment" onPress={() => router.push({ pathname: '/appointments/new', params: { patientId: p.id } })} />
      ) : null}

      {can('appointment:read') ? (
        <>
          <Heading>Appointments</Heading>
          {appts.isPending ? <Loading /> : null}
          {appts.isError ? <ErrorBanner message={appts.error.message} onRetry={() => appts.refetch()} /> : null}
          {appts.data?.items.length === 0 ? <Empty>No appointments yet.</Empty> : null}
          {appts.data?.items.map((a) => (
            <Card key={a.id}>
              <Text style={{ color: colors.text }}>
                {new Date(a.startsAt).toLocaleDateString('en-IN', { timeZone: tz })} · {formatTime(a.startsAt, tz)}
              </Text>
              <Muted>
                {a.doctor.fullName} · {a.status.replace('_', ' ')}
                {a.tokenNumber ? ` · Token ${a.tokenNumber}` : ''}
              </Muted>
            </Card>
          ))}
        </>
      ) : null}
    </Screen>
  );
}
