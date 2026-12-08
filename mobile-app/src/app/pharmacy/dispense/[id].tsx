import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useRef, useState } from 'react';
import { Alert, Pressable, Text } from 'react-native';
import { apiFetch } from '../../../api/client';
import { Button } from '../../../components/Button';
import { Card, ErrorBanner, Heading, Loading, Muted, Screen } from '../../../components/Screen';
import { TextField } from '../../../components/TextField';
import { newIdempotencyKey } from '../../../features/appointments/time';
import { useAuth } from '../../../features/auth/AuthContext';
import { colors, radius, spacing } from '../../../theme/tokens';

interface Item {
  id: string;
  medicineName: string;
  inventoryItemId: string | null;
  dose: string;
  frequency: string;
  quantity: number;
  remainingQuantity: number;
}
interface Rx {
  id: string;
  status: string;
  encounter: { patient: { fullName: string; uhid: string } };
  items: Item[];
}
interface Medicine { id: string; name: string; strength: string; form: string; onHand?: number }

function ItemRow({
  item, facilityId, qty, setQty, medicineId, setMedicineId,
}: {
  item: Item; facilityId: string; qty: string; setQty: (v: string) => void;
  medicineId: string | null; setMedicineId: (v: string) => void;
}) {
  const [search, setSearch] = useState(item.medicineName.split(' ')[0] ?? '');
  const needsPick = !item.inventoryItemId;
  const meds = useQuery({
    queryKey: ['medicines', facilityId, needsPick ? search : item.inventoryItemId],
    enabled: needsPick ? search.trim().length >= 2 : true,
    queryFn: ({ signal }) =>
      apiFetch<{ items: Medicine[] }>(`/api/v1/pharmacy/medicines?facilityId=${facilityId}&pageSize=10&q=${encodeURIComponent(needsPick ? search : item.medicineName.split(' ')[0])}`, { signal }),
  });
  const chosen = meds.data?.items.find((m) => m.id === (item.inventoryItemId ?? medicineId));

  return (
    <Card>
      <Text style={{ color: colors.text, fontWeight: '600' }}>{item.medicineName}</Text>
      <Muted>{item.dose} · {item.frequency} · prescribed {item.quantity} · remaining {item.remainingQuantity}</Muted>
      {item.remainingQuantity === 0 ? (
        <Muted>Fully dispensed.</Muted>
      ) : (
        <>
          {needsPick ? (
            <>
              <TextField label="Find medicine in stock catalogue" value={search} onChangeText={setSearch} />
              {meds.data?.items.map((m) => (
                <Pressable
                  key={m.id}
                  accessibilityRole="radio"
                  accessibilityState={{ selected: medicineId === m.id }}
                  onPress={() => setMedicineId(m.id)}
                  style={{
                    padding: spacing.md, borderRadius: radius.md, borderWidth: 1,
                    borderColor: medicineId === m.id ? colors.primary : colors.border,
                  }}
                >
                  <Text style={{ color: colors.text }}>{m.name} {m.strength} {m.form} — {m.onHand ?? 0} in stock</Text>
                </Pressable>
              ))}
            </>
          ) : chosen ? (
            <Muted>{chosen.onHand ?? 0} in stock at this facility</Muted>
          ) : null}
          <TextField label="Quantity to dispense now" keyboardType="number-pad" value={qty} onChangeText={setQty} />
        </>
      )}
    </Card>
  );
}

export default function Dispense() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { facility } = useAuth();
  const router = useRouter();
  const qc = useQueryClient();
  const [qtys, setQtys] = useState<Record<string, string>>({});
  const [picked, setPicked] = useState<Record<string, string>>({});

  const rx = useQuery({
    queryKey: ['prescription', id],
    queryFn: ({ signal }) => apiFetch<Rx>(`/api/v1/prescriptions/${id}`, { signal }),
  });

  // Reused if the same dispense is retried after a network failure, so the server dispenses only once.
  const dispenseKey = useRef(newIdempotencyKey());
  const dispense = useMutation({
    mutationFn: (lines: object[]) =>
      apiFetch(`/api/v1/prescriptions/${id}/dispense`, { method: 'POST', body: { lines }, headers: { 'Idempotency-Key': dispenseKey.current } }),
    onSuccess: async () => {
      dispenseKey.current = newIdempotencyKey();
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['prescriptions'] }),
        qc.invalidateQueries({ queryKey: ['prescription', id] }),
        qc.invalidateQueries({ queryKey: ['low-stock'] }),
      ]);
      router.back();
    },
    // Stock may have changed under us; show current numbers.
    onError: () => void qc.invalidateQueries({ queryKey: ['medicines'] }),
  });

  if (rx.isPending) return <Loading label="Loading prescription" />;
  if (rx.isError) return <Screen><ErrorBanner message={rx.error.message} onRetry={() => rx.refetch()} /></Screen>;
  if (!facility) return null;

  const items = rx.data.items;
  const lines = items
    .map((i) => ({
      prescriptionItemId: i.id,
      inventoryItemId: i.inventoryItemId ?? picked[i.id],
      quantity: Number(qtys[i.id] ?? 0),
      remaining: i.remainingQuantity,
    }))
    .filter((l) => l.quantity > 0);
  const invalid = lines.some((l) => !Number.isInteger(l.quantity) || l.quantity > l.remaining || !l.inventoryItemId);

  return (
    <Screen>
      <Heading>{rx.data.encounter.patient.fullName}</Heading>
      <Muted>{rx.data.encounter.patient.uhid} · {rx.data.status.replace('_', ' ')}</Muted>
      {items.map((i) => (
        <ItemRow
          key={i.id}
          item={i}
          facilityId={facility.id}
          qty={qtys[i.id] ?? ''}
          setQty={(v) => setQtys((s) => ({ ...s, [i.id]: v }))}
          medicineId={picked[i.id] ?? null}
          setMedicineId={(v) => setPicked((s) => ({ ...s, [i.id]: v }))}
        />
      ))}
      {invalid ? <Muted>Check quantities (not more than remaining) and choose a medicine for each line.</Muted> : null}
      {dispense.isError ? <ErrorBanner message={dispense.error.message} /> : null}
      <Button
        label="Confirm dispensing"
        disabled={lines.length === 0 || invalid}
        loading={dispense.isPending}
        onPress={() =>
          Alert.alert('Confirm dispensing', 'Stock will be deducted from the earliest-expiring batches.', [
            { text: 'Back', style: 'cancel' },
            { text: 'Dispense', onPress: () => dispense.mutate(lines.map(({ remaining: _r, ...l }) => l)) },
          ])
        }
      />
    </Screen>
  );
}
