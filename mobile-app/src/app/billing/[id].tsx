import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocalSearchParams } from 'expo-router';
import { useRef, useState } from 'react';
import { Alert, Text, View } from 'react-native';
import { apiFetch } from '../../api/client';
import { Button } from '../../components/Button';
import { Chips } from '../../components/Chips';
import { Card, ErrorBanner, Heading, Loading, Muted, Screen } from '../../components/Screen';
import { TextField } from '../../components/TextField';
import { useAuth } from '../../features/auth/AuthContext';
import { newIdempotencyKey } from '../../features/appointments/time';
import { formatMoney, parseRupees } from '../../features/billing/money';
import { colors } from '../../theme/tokens';

type Method = 'CASH' | 'CARD' | 'UPI';
interface Payment { id: string; amount: number; method: string; receiptNumber: string; createdAt: string }
interface Refund { id: string; paymentId: string; amount: number; status: string; reason: string; requestedById: string }
interface Invoice {
  id: string; number: string | null; status: string; total: number; amountPaid: number; amountRefunded: number;
  balance: number; netPaid: number; version: number;
  items: { id: string; description: string; quantity: number; unitPrice: number; lineTotal: number }[];
  payments: Payment[]; refunds: Refund[];
}

export default function InvoiceScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { me, can } = useAuth();
  const qc = useQueryClient();
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<Method>('CASH');
  const [refundFor, setRefundFor] = useState<string | null>(null);
  const [refundAmount, setRefundAmount] = useState('');
  const [reason, setReason] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<{ receiptNumber: string; amount: number; method: string } | null>(null);
  // One key per payment attempt: a retry after a network drop cannot charge twice.
  const payKey = useRef(newIdempotencyKey());

  const q = useQuery({ queryKey: ['invoice', id], queryFn: ({ signal }) => apiFetch<Invoice>(`/api/v1/invoices/${id}`, { signal }) });
  const refresh = () => Promise.all([qc.invalidateQueries({ queryKey: ['invoice', id] }), qc.invalidateQueries({ queryKey: ['invoices'] })]);

  const act = useMutation({
    mutationFn: (a: { path: string; body?: object; headers?: Record<string, string> }) =>
      apiFetch(a.path, { method: 'POST', body: a.body ?? {}, headers: a.headers }),
    onSuccess: refresh,
    onError: () => void refresh(),
  });

  if (q.isPending) return <Loading label="Loading invoice" />;
  if (q.isError) return <Screen><ErrorBanner message={q.error.message} onRetry={() => q.refetch()} /></Screen>;
  const inv = q.data;
  const payable = inv.status === 'ISSUED' || inv.status === 'PARTIALLY_PAID';

  const showReceipt = async (paymentId: string) => {
    try {
      setReceipt(await apiFetch(`/api/v1/payments/${paymentId}/receipt`));
    } catch {
      setReceipt(null);
    }
  };

  return (
    <Screen>
      <Heading>{inv.number ?? 'Draft invoice'}</Heading>
      <Muted>{inv.status.replace('_', ' ')}</Muted>
      <Card>
        {inv.items.map((i) => (
          <Text key={i.id} style={{ color: colors.text }}>{i.description} × {i.quantity} — {formatMoney(i.lineTotal)}</Text>
        ))}
        <Text style={{ color: colors.text, fontWeight: '700' }}>Total {formatMoney(inv.total)}</Text>
        <Text style={{ color: colors.text }}>Paid {formatMoney(inv.amountPaid)} · Refunded {formatMoney(inv.amountRefunded)}</Text>
        <Text style={{ color: colors.text }}>Balance {formatMoney(inv.balance)}</Text>
      </Card>

      {act.isError ? <ErrorBanner message={act.error.message} /> : null}

      {inv.status === 'DRAFT' && can('invoice:manage') ? (
        <>
          <Muted>Issued invoices cannot be edited. Review the lines before issuing.</Muted>
          <Button
            label="Issue invoice"
            loading={act.isPending}
            onPress={() =>
              Alert.alert('Issue this invoice?', 'It will be numbered and can no longer be edited.', [
                { text: 'Back', style: 'cancel' },
                { text: 'Issue', onPress: () => act.mutate({ path: `/api/v1/invoices/${id}/issue` }) },
              ])
            }
          />
        </>
      ) : null}

      {payable && can('payment:record') ? (
        <Card>
          <Heading>Record payment</Heading>
          <TextField label={`Amount (₹) — balance ${formatMoney(inv.balance)}`} keyboardType="decimal-pad" value={amount} onChangeText={setAmount} />
          <Chips value={method} onChange={setMethod} options={[{ value: 'CASH', label: 'Cash' }, { value: 'CARD', label: 'Card' }, { value: 'UPI', label: 'UPI' }]} />
          {formError ? <Text accessibilityRole="alert" style={{ color: colors.danger }}>{formError}</Text> : null}
          <Button
            label="Record payment"
            loading={act.isPending}
            onPress={() => {
              const paise = parseRupees(amount);
              if (paise === null) return setFormError('Enter a valid amount such as 500 or 500.50');
              if (paise > inv.balance) return setFormError('That is more than the outstanding balance');
              setFormError(null);
              act.mutate(
                { path: `/api/v1/invoices/${id}/payments`, body: { amount: paise, method }, headers: { 'Idempotency-Key': payKey.current } },
                { onSuccess: () => { setAmount(''); payKey.current = newIdempotencyKey(); } },
              );
            }}
          />
        </Card>
      ) : null}

      {inv.payments.length > 0 ? <Heading>Payments</Heading> : null}
      {inv.payments.map((p) => (
        <Card key={p.id}>
          <Text style={{ color: colors.text }}>{p.receiptNumber} · {formatMoney(p.amount)} · {p.method}</Text>
          <Button label="View receipt" variant="secondary" onPress={() => void showReceipt(p.id)} />
          {can('refund:request') && refundFor !== p.id ? (
            <Button label="Request refund" variant="secondary" onPress={() => { setRefundFor(p.id); setRefundAmount(''); setReason(''); }} />
          ) : null}
          {refundFor === p.id ? (
            <View style={{ gap: 8 }}>
              <TextField label="Refund amount (₹)" keyboardType="decimal-pad" value={refundAmount} onChangeText={setRefundAmount} />
              <TextField label="Reason" value={reason} onChangeText={setReason} />
              <Button
                label="Submit refund request"
                variant="danger"
                loading={act.isPending}
                onPress={() => {
                  const paise = parseRupees(refundAmount);
                  if (paise === null || reason.trim().length < 5) return setFormError('Enter an amount and a reason of at least 5 characters');
                  setFormError(null);
                  act.mutate({ path: `/api/v1/payments/${p.id}/refunds`, body: { amount: paise, reason: reason.trim() } }, { onSuccess: () => setRefundFor(null) });
                }}
              />
              <Button label="Cancel" variant="secondary" onPress={() => setRefundFor(null)} />
            </View>
          ) : null}
        </Card>
      ))}

      {receipt ? (
        <Card>
          <Heading>Receipt {receipt.receiptNumber}</Heading>
          <Text style={{ color: colors.text }}>{formatMoney(receipt.amount)} · {receipt.method}</Text>
          <Button label="Close" variant="secondary" onPress={() => setReceipt(null)} />
        </Card>
      ) : null}

      {inv.refunds.length > 0 ? <Heading>Refunds</Heading> : null}
      {inv.refunds.map((r) => (
        <Card key={r.id}>
          <Text style={{ color: colors.text }}>{formatMoney(r.amount)} · {r.status}</Text>
          <Muted>{r.reason}</Muted>
          {r.status === 'REQUESTED' && can('refund:approve') ? (
            r.requestedById === me?.id ? (
              <Muted>Another person must approve your request.</Muted>
            ) : (
              <View style={{ gap: 8 }}>
                <Button label="Approve refund" loading={act.isPending} onPress={() => act.mutate({ path: `/api/v1/refunds/${r.id}/approve` })} />
                <Button label="Reject" variant="secondary" onPress={() => act.mutate({ path: `/api/v1/refunds/${r.id}/reject` })} />
              </View>
            )
          ) : null}
        </Card>
      ))}
    </Screen>
  );
}
