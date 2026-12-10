import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Text, View } from 'react-native';
import { apiFetch } from '../../api/client';
import { Button } from '../../components/Button';
import { Chips } from '../../components/Chips';
import { Card, Empty, ErrorBanner, Loading, Muted, Screen } from '../../components/Screen';
import { TextField } from '../../components/TextField';
import { useAuth } from '../../features/auth/AuthContext';
import { LabResultView, type DiagnosticCategory, type LabResultData } from '../../features/lab/LabResult';
import { colors, spacing, typography } from '../../theme/tokens';

type Status = 'ORDERED' | 'SAMPLE_COLLECTED' | 'IN_PROCESS' | 'RESULT_ENTERED' | 'APPROVED';
interface Order {
  id: string;
  testName: string;
  category?: DiagnosticCategory;
  priority: 'ROUTINE' | 'URGENT' | 'STAT';
  status: Status | 'CANCELLED';
  encounter: { patient: { uhid: string; fullName: string } };
  results: LabResultData[];
  attachments?: { id: string }[];
}

const FILTERS: { value: Status; label: string }[] = [
  { value: 'ORDERED', label: 'To collect' },
  { value: 'SAMPLE_COLLECTED', label: 'Collected' },
  { value: 'IN_PROCESS', label: 'Processing' },
  { value: 'RESULT_ENTERED', label: 'To approve' },
  { value: 'APPROVED', label: 'Done' },
];

function OrderCard({ order }: { order: Order }) {
  const { me, can } = useAuth();
  const qc = useQueryClient();
  const [value, setValue] = useState('');
  const [unit, setUnit] = useState('');
  const [range, setRange] = useState('');
  const [report, setReport] = useState('');
  const imaging = order.category === 'IMAGING';

  const act = useMutation({
    mutationFn: (a: { path: string; body?: object }) => apiFetch(`/api/v1/lab-orders/${order.id}/${a.path}`, { method: 'POST', body: a.body ?? {} }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['lab-orders'] }),
    onError: () => void qc.invalidateQueries({ queryKey: ['lab-orders'] }),
  });

  const record = can('lab:result:record');
  const approve = can('lab:result:approve');
  const mine = order.results[0]?.enteredById === me?.id;

  return (
    <Card>
      <Text style={{ ...typography.heading, color: colors.text }}>{order.testName}{imaging ? ' (imaging)' : ''}</Text>
      <Muted>
        {order.encounter.patient.fullName} · {order.encounter.patient.uhid}
        {order.priority !== 'ROUTINE' ? ` · ${order.priority}` : ''}
      </Muted>
      {order.results[0] ? <LabResultView r={order.results[0]} files={order.attachments?.length} /> : null}
      {act.isError ? <ErrorBanner message={act.error.message} /> : null}

      {order.status === 'ORDERED' && record ? (
        <Button label="Collect sample" loading={act.isPending} onPress={() => act.mutate({ path: 'collect-sample' })} />
      ) : null}
      {order.status === 'SAMPLE_COLLECTED' && record ? (
        <Button label="Start processing" loading={act.isPending} onPress={() => act.mutate({ path: 'start-processing' })} />
      ) : null}
      {order.status === 'IN_PROCESS' && record ? (
        <View style={{ gap: spacing.sm }}>
          {!imaging ? (
            <>
              <TextField label="Result value" value={value} onChangeText={setValue} />
              <TextField label="Unit" value={unit} onChangeText={setUnit} />
              <TextField label="Reference range" value={range} onChangeText={setRange} />
            </>
          ) : null}
          <TextField label={imaging ? 'Report / impression' : 'Report text (optional)'} value={report} onChangeText={setReport} multiline />
          <Muted>Several parameters or report files: use the web portal.</Muted>
          <Button
            label="Save result"
            disabled={value.trim().length === 0 && report.trim().length === 0}
            loading={act.isPending}
            onPress={() =>
              act.mutate({
                path: 'result',
                body: {
                  value: value.trim() || undefined,
                  unit: value.trim() ? unit.trim() || undefined : undefined,
                  referenceRange: value.trim() ? range.trim() || undefined : undefined,
                  conclusion: report.trim() || undefined,
                },
              })
            }
          />
        </View>
      ) : null}
      {order.status === 'RESULT_ENTERED' && approve ? (
        mine ? (
          <Muted>A different team member must approve this result.</Muted>
        ) : (
          <Button label="Approve result" loading={act.isPending} onPress={() => act.mutate({ path: 'approve' })} />
        )
      ) : null}
    </Card>
  );
}

export default function Laboratory() {
  const { facility } = useAuth();
  const [status, setStatus] = useState<Status>('ORDERED');

  const list = useQuery({
    queryKey: ['lab-orders', facility?.id, status],
    enabled: !!facility,
    refetchInterval: 30_000,
    queryFn: ({ signal }) =>
      apiFetch<{ items: Order[] }>(`/api/v1/lab-orders?facilityId=${facility!.id}&status=${status}&pageSize=50`, { signal }),
  });

  if (!facility) return <Screen><Empty>Select a facility first.</Empty></Screen>;
  return (
    <Screen>
      <Chips value={status} onChange={setStatus} options={FILTERS} />
      {list.isPending ? <Loading label="Loading tests" /> : null}
      {list.isError ? <ErrorBanner message={list.error.message} onRetry={() => list.refetch()} /> : null}
      {list.data?.items.length === 0 ? <Empty>Nothing in this stage.</Empty> : null}
      {list.data?.items.map((o) => <OrderCard key={o.id} order={o} />)}
    </Screen>
  );
}
