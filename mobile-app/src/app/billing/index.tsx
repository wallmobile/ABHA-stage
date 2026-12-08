import { useQuery } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Pressable, Text } from 'react-native';
import { apiFetch } from '../../api/client';
import { Chips } from '../../components/Chips';
import { Card, Empty, ErrorBanner, Loading, Muted, Screen } from '../../components/Screen';
import { useAuth } from '../../features/auth/AuthContext';
import { formatMoney } from '../../features/billing/money';
import { colors, typography } from '../../theme/tokens';

type Filter = 'ISSUED' | 'PARTIALLY_PAID' | 'PAID' | 'DRAFT';
interface Invoice { id: string; number: string | null; status: string; total: number; balance: number; createdAt: string }

const FILTERS: { value: Filter; label: string }[] = [
  { value: 'ISSUED', label: 'Unpaid' },
  { value: 'PARTIALLY_PAID', label: 'Part-paid' },
  { value: 'PAID', label: 'Paid' },
  { value: 'DRAFT', label: 'Drafts' },
];

export default function Billing() {
  const { facility } = useAuth();
  const router = useRouter();
  const [status, setStatus] = useState<Filter>('ISSUED');

  const list = useQuery({
    queryKey: ['invoices', facility?.id, status],
    enabled: !!facility,
    queryFn: ({ signal }) => apiFetch<{ items: Invoice[] }>(`/api/v1/invoices?facilityId=${facility!.id}&status=${status}&pageSize=50`, { signal }),
  });

  if (!facility) return <Screen><Empty>Select a facility first.</Empty></Screen>;
  return (
    <Screen>
      <Muted>To raise an invoice, open the patient and choose “New invoice”.</Muted>
      <Chips value={status} onChange={setStatus} options={FILTERS} />
      {list.isPending ? <Loading label="Loading invoices" /> : null}
      {list.isError ? <ErrorBanner message={list.error.message} onRetry={() => list.refetch()} /> : null}
      {list.data?.items.length === 0 ? <Empty>No invoices here.</Empty> : null}
      {list.data?.items.map((i) => (
        <Pressable key={i.id} accessibilityRole="button" onPress={() => router.push({ pathname: '/billing/[id]', params: { id: i.id } })}>
          <Card>
            <Text style={{ ...typography.heading, color: colors.text }}>{i.number ?? 'Draft'}</Text>
            <Muted>
              Total {formatMoney(i.total)} · Balance {formatMoney(i.balance)} · {i.status.replace('_', ' ')}
            </Muted>
          </Card>
        </Pressable>
      ))}
    </Screen>
  );
}
