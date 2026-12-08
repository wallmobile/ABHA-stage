import { useQuery } from '@tanstack/react-query';
import { apiFetch } from '../api/client';
import { Button } from '../components/Button';
import { Empty, ErrorBanner, Loading, Muted, Screen } from '../components/Screen';
import { AppointmentCard, type Appointment } from '../features/appointments/AppointmentCard';
import { useAuth } from '../features/auth/AuthContext';

export default function Queue() {
  const { facility, me, can } = useAuth();
  const tz = facility?.timezone ?? 'Asia/Kolkata';
  // Doctors see their own queue; front-desk roles see the whole facility.
  const doctorFilter = me && can('queue:advance') ? `&doctorId=${me.id}` : '';

  const queue = useQuery({
    queryKey: ['queue', facility?.id, doctorFilter],
    enabled: !!facility,
    refetchInterval: 20_000,
    queryFn: ({ signal }) =>
      apiFetch<{ date: string; items: Appointment[] }>(`/api/v1/appointments/queue/today?facilityId=${facility!.id}${doctorFilter}`, { signal }),
  });

  if (!facility) return <Screen><Empty>Select a facility first.</Empty></Screen>;

  return (
    <Screen>
      <Muted>
        {facility.name}{queue.data ? ` · ${queue.data.date}` : ''} · refreshes automatically
      </Muted>
      {queue.isPending ? <Loading label="Loading queue" /> : null}
      {queue.isError ? <ErrorBanner message={queue.error.message} onRetry={() => queue.refetch()} /> : null}
      {queue.data?.items.length === 0 ? <Empty>Nobody is waiting.</Empty> : null}
      {queue.data?.items.map((a) => <AppointmentCard key={a.id} appt={a} timeZone={tz} />)}
      <Button label="Refresh now" variant="secondary" loading={queue.isFetching} onPress={() => queue.refetch()} />
    </Screen>
  );
}
