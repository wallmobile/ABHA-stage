import { useQuery } from '@tanstack/react-query';
import { RefreshControl } from 'react-native';
import { apiFetch } from '../../api/client';
import { Empty, ErrorBanner, Loading, Muted, Screen } from '../../components/Screen';
import { AppointmentCard, type Appointment } from '../../features/appointments/AppointmentCard';
import { localDate } from '../../features/appointments/time';
import { useAuth } from '../../features/auth/AuthContext';

export default function Appointments() {
  const { facility } = useAuth();
  const tz = facility?.timezone ?? 'Asia/Kolkata';
  const today = localDate(new Date(), tz);

  const list = useQuery({
    queryKey: ['appointments', facility?.id, today],
    enabled: !!facility,
    queryFn: ({ signal }) =>
      apiFetch<{ items: Appointment[] }>(`/api/v1/appointments?facilityId=${facility!.id}&date=${today}&pageSize=100`, { signal }),
  });

  if (!facility) return <Screen><Empty>Select a facility first.</Empty></Screen>;

  return (
    <Screen>
      <Muted>
        {facility.name} · {today}
      </Muted>
      {list.isPending ? <Loading label="Loading appointments" /> : null}
      {list.isError ? <ErrorBanner message={list.error.message} onRetry={() => list.refetch()} /> : null}
      {list.data?.items.length === 0 ? <Empty>No appointments today.</Empty> : null}
      {list.data?.items.map((a) => <AppointmentCard key={a.id} appt={a} timeZone={tz} />)}
      {list.isFetching && !list.isPending ? <RefreshControl refreshing /> : null}
      {list.isError && list.data ? <Muted>Showing earlier results that may be out of date.</Muted> : null}
    </Screen>
  );
}
