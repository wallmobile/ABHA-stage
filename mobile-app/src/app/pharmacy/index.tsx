import { useQuery } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { Pressable, Text } from 'react-native';
import { apiFetch } from '../../api/client';
import { Card, Empty, ErrorBanner, Heading, Loading, Muted, Screen } from '../../components/Screen';
import { useAuth } from '../../features/auth/AuthContext';
import { colors, typography } from '../../theme/tokens';

interface Rx {
  id: string;
  status: string;
  createdAt: string;
  encounter: { patient: { fullName: string; uhid: string } };
  items: { id: string; medicineName: string; remainingQuantity: number }[];
}

export default function Pharmacy() {
  const { facility, can } = useAuth();
  const router = useRouter();

  const queue = useQuery({
    queryKey: ['prescriptions', facility?.id],
    enabled: !!facility,
    refetchInterval: 30_000,
    queryFn: ({ signal }) => apiFetch<{ items: Rx[] }>(`/api/v1/prescriptions?facilityId=${facility!.id}&pageSize=50`, { signal }),
  });
  const low = useQuery({
    queryKey: ['low-stock', facility?.id],
    enabled: !!facility && can('inventory:manage'),
    queryFn: ({ signal }) =>
      apiFetch<{ items: { id: string; name: string; strength: string; onHand: number; reorderLevel: number }[] }>(
        `/api/v1/pharmacy/low-stock?facilityId=${facility!.id}`, { signal },
      ),
  });

  if (!facility) return <Screen><Empty>Select a facility first.</Empty></Screen>;
  return (
    <Screen>
      {low.data && low.data.items.length > 0 ? (
        <Card>
          <Heading>Low stock</Heading>
          {low.data.items.slice(0, 8).map((i) => (
            <Text key={i.id} style={{ color: colors.warning }}>
              {i.name} {i.strength} — {i.onHand} on hand (reorder at {i.reorderLevel})
            </Text>
          ))}
        </Card>
      ) : null}

      <Heading>Waiting to dispense</Heading>
      {queue.isPending ? <Loading label="Loading prescriptions" /> : null}
      {queue.isError ? <ErrorBanner message={queue.error.message} onRetry={() => queue.refetch()} /> : null}
      {queue.data?.items.length === 0 ? <Empty>No prescriptions waiting.</Empty> : null}
      {queue.data?.items.map((rx) => (
        <Pressable key={rx.id} accessibilityRole="button" onPress={() => router.push({ pathname: '/pharmacy/dispense/[id]', params: { id: rx.id } })}>
          <Card>
            <Text style={{ ...typography.heading, color: colors.text }}>{rx.encounter.patient.fullName}</Text>
            <Muted>
              {rx.encounter.patient.uhid} · {rx.status.replace('_', ' ')}
            </Muted>
            {rx.items.map((i) => (
              <Text key={i.id} style={{ color: colors.text }}>
                {i.medicineName} — {i.remainingQuantity} to dispense
              </Text>
            ))}
          </Card>
        </Pressable>
      ))}
    </Screen>
  );
}
