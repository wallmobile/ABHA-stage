import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { Text, View } from 'react-native';
import { apiFetch } from '../../api/client';
import { Button } from '../../components/Button';
import { Card, ErrorBanner, Heading, Muted, Screen } from '../../components/Screen';
import { TextField } from '../../components/TextField';
import { useAuth } from '../../features/auth/AuthContext';
import { formatMoney, parseRupees } from '../../features/billing/money';
import { colors } from '../../theme/tokens';

interface Line { description: string; quantity: number; unitPrice: number }

export default function NewInvoice() {
  const { patientId } = useLocalSearchParams<{ patientId: string }>();
  const { facility } = useAuth();
  const router = useRouter();
  const qc = useQueryClient();
  const [lines, setLines] = useState<Line[]>([]);
  const [desc, setDesc] = useState('');
  const [qty, setQty] = useState('1');
  const [price, setPrice] = useState('');
  const [error, setError] = useState<string | null>(null);

  const create = useMutation({
    mutationFn: () => apiFetch<{ id: string }>('/api/v1/invoices', { method: 'POST', body: { facilityId: facility!.id, patientId, items: lines } }),
    onSuccess: async (inv) => {
      await qc.invalidateQueries({ queryKey: ['invoices'] });
      router.replace({ pathname: '/billing/[id]', params: { id: inv.id } });
    },
  });

  const total = lines.reduce((s, l) => s + l.quantity * l.unitPrice, 0);

  return (
    <Screen>
      <Heading>New invoice</Heading>
      {lines.map((l, i) => (
        <Text key={i} style={{ color: colors.text }}>
          {l.description} × {l.quantity} — {formatMoney(l.quantity * l.unitPrice)}
        </Text>
      ))}
      <Card>
        <TextField label="Description" value={desc} onChangeText={setDesc} />
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <View style={{ flex: 1 }}><TextField label="Qty" keyboardType="number-pad" value={qty} onChangeText={setQty} /></View>
          <View style={{ flex: 2 }}><TextField label="Unit price (₹)" keyboardType="decimal-pad" value={price} onChangeText={setPrice} /></View>
        </View>
        {error ? <Text accessibilityRole="alert" style={{ color: colors.danger }}>{error}</Text> : null}
        <Button
          label="Add line"
          variant="secondary"
          onPress={() => {
            const unitPrice = parseRupees(price);
            const quantity = Number(qty);
            if (desc.trim().length < 2) return setError('Enter a description');
            if (!Number.isInteger(quantity) || quantity < 1 || quantity > 1000) return setError('Quantity must be 1-1000');
            if (unitPrice === null) return setError('Enter a valid price such as 250 or 250.50');
            setError(null);
            setLines((s) => [...s, { description: desc.trim(), quantity, unitPrice }]);
            setDesc(''); setQty('1'); setPrice('');
          }}
        />
      </Card>
      <Muted>Total {formatMoney(total)}. The server recalculates this when saving.</Muted>
      {create.isError ? <ErrorBanner message={create.error.message} /> : null}
      <Button label="Save as draft" disabled={lines.length === 0 || !facility} loading={create.isPending} onPress={() => create.mutate()} />
    </Screen>
  );
}
