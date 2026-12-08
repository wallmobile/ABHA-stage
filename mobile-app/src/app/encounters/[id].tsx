import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Alert, Text, View } from 'react-native';
import { ApiError, apiFetch } from '../../api/client';
import { Button } from '../../components/Button';
import { Chips } from '../../components/Chips';
import { Card, ErrorBanner, Heading, Loading, Muted, Screen } from '../../components/Screen';
import { TextField } from '../../components/TextField';
import { useAuth } from '../../features/auth/AuthContext';
import { diagnosisSchema, rxItemSchema, vitalsPayload, vitalsSchema } from '../../features/clinical/schemas';
import { colors, spacing } from '../../theme/tokens';

interface Vital { id: string; recordedAt: string; systolic?: number; diastolic?: number; pulse?: number; spo2?: number; temperatureC?: number; weightKg?: number; voidedAt: string | null }
interface Note { id: string; kind: string; text: string; supersedesId: string | null; authorId: string }
interface Diagnosis { id: string; description: string; code: string | null; type: string; enteredInError: boolean }
interface RxItem { id: string; medicineName: string; dose: string; frequency: string; durationDays: number; quantity: number }
interface Rx { id: string; status: string; items: RxItem[] }
interface Lab { id: string; testName: string; status: string; results: { value: string; unit: string | null; flag: string | null }[] }
interface Encounter {
  id: string;
  status: 'OPEN' | 'COMPLETED';
  doctorId: string;
  patient: { fullName: string; uhid: string; dateOfBirth: string; gender: string };
  vitals: Vital[];
  notes: Note[];
  diagnoses: Diagnosis[];
  prescriptions: Rx[];
  labOrders: Lab[];
}

const VITAL_FIELDS = [
  ['systolic', 'Systolic (mmHg)'], ['diastolic', 'Diastolic (mmHg)'], ['pulse', 'Pulse (/min)'],
  ['spo2', 'SpO2 (%)'], ['temperatureC', 'Temp (°C)'], ['weightKg', 'Weight (kg)'],
] as const;

function useEncounterAction<T>(encounterId: string, fn: (v: T) => Promise<unknown>, onDone?: () => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['encounter', encounterId] });
      onDone?.();
    },
  });
}

export default function EncounterScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { me, can } = useAuth();
  const qc = useQueryClient();

  const q = useQuery({
    queryKey: ['encounter', id],
    queryFn: ({ signal }) => apiFetch<Encounter>(`/api/v1/encounters/${id}`, { signal }),
  });

  if (q.isPending) return <Loading label="Loading record" />;
  if (q.isError) return <Screen><ErrorBanner message={q.error.message} onRetry={() => q.refetch()} /></Screen>;

  const e = q.data;
  const open = e.status === 'OPEN';
  const isOwnerDoctor = me?.id === e.doctorId;

  return (
    <Screen>
      <Heading>{e.patient.fullName}</Heading>
      <Muted>
        {e.patient.uhid} · {e.patient.gender} · DOB {e.patient.dateOfBirth} · {open ? 'Open' : 'Completed'}
      </Muted>
      {!open ? <Muted>This record is closed. Corrections are made as amendments and are kept in the history.</Muted> : null}

      <VitalsSection e={e} canRecord={open && can('vitals:record')} />
      <NotesSection e={e} canDoctor={open && isOwnerDoctor && can('encounter:manage')} canNurse={open && can('nursing:note')} />
      <DiagnosesSection e={e} canAdd={open && isOwnerDoctor && can('diagnosis:record')} />
      <PrescriptionSection e={e} canAdd={open && isOwnerDoctor && can('prescription:create')} />
      <LabSection e={e} canOrder={open && isOwnerDoctor && can('lab:order:create')} />
      {open && isOwnerDoctor && can('encounter:manage') ? (
        <CompleteSection e={e} onDone={() => void qc.invalidateQueries({ queryKey: ['appointments'] })} />
      ) : null}
    </Screen>
  );
}

function VitalsSection({ e, canRecord }: { e: Encounter; canRecord: boolean }) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const save = useEncounterAction(
    e.id,
    (body: Record<string, number>) => apiFetch(`/api/v1/encounters/${e.id}/vitals`, { method: 'POST', body }),
    () => setValues({}),
  );
  const live = e.vitals.filter((v) => !v.voidedAt);

  return (
    <Card>
      <Heading>Vitals</Heading>
      {live.length === 0 ? <Muted>None recorded.</Muted> : null}
      {live.slice(-3).map((v) => (
        <Text key={v.id} style={{ color: colors.text }}>
          {[v.systolic && v.diastolic ? `BP ${v.systolic}/${v.diastolic}` : null, v.pulse ? `Pulse ${v.pulse}` : null,
            v.spo2 ? `SpO2 ${v.spo2}%` : null, v.temperatureC ? `${v.temperatureC}°C` : null, v.weightKg ? `${v.weightKg} kg` : null]
            .filter(Boolean).join(' · ')}
        </Text>
      ))}
      {canRecord ? (
        <View style={{ gap: spacing.sm }}>
          {VITAL_FIELDS.map(([key, label]) => (
            <TextField key={key} label={label} keyboardType="decimal-pad" value={values[key] ?? ''}
              onChangeText={(t) => setValues((s) => ({ ...s, [key]: t }))} />
          ))}
          {error ? <Text accessibilityRole="alert" style={{ color: colors.danger }}>{error}</Text> : null}
          {save.isError ? <ErrorBanner message={save.error.message} /> : null}
          <Button
            label="Record vitals"
            loading={save.isPending}
            onPress={() => {
              const parsed = vitalsSchema.safeParse(values);
              if (!parsed.success) return setError(parsed.error.issues[0].message);
              setError(null);
              save.mutate(vitalsPayload(parsed.data));
            }}
          />
        </View>
      ) : null}
    </Card>
  );
}

function NotesSection({ e, canDoctor, canNurse }: { e: Encounter; canDoctor: boolean; canNurse: boolean }) {
  const [text, setText] = useState('');
  const save = useEncounterAction(
    e.id,
    (b: { path: string; text: string }) => apiFetch(`/api/v1/encounters/${e.id}/${b.path}`, { method: 'POST', body: { text: b.text } }),
    () => setText(''),
  );
  return (
    <Card>
      <Heading>Notes</Heading>
      {e.notes.length === 0 ? <Muted>No notes yet.</Muted> : null}
      {e.notes.map((n) => (
        <View key={n.id}>
          <Muted>{n.kind === 'NURSING' ? 'Nursing' : 'Consultation'}{n.supersedesId ? ' (amended)' : ''}</Muted>
          <Text style={{ color: colors.text }}>{n.text}</Text>
        </View>
      ))}
      {canDoctor || canNurse ? (
        <>
          <TextField label={canDoctor ? 'Consultation note' : 'Nursing note'} value={text} onChangeText={setText} multiline />
          {save.isError ? <ErrorBanner message={save.error.message} /> : null}
          <Button
            label="Add note"
            disabled={text.trim().length === 0}
            loading={save.isPending}
            onPress={() => save.mutate({ path: canDoctor ? 'notes' : 'nursing-notes', text: text.trim() })}
          />
        </>
      ) : null}
    </Card>
  );
}

function DiagnosesSection({ e, canAdd }: { e: Encounter; canAdd: boolean }) {
  const [description, setDescription] = useState('');
  const [code, setCode] = useState('');
  const [type, setType] = useState<'PRIMARY' | 'SECONDARY'>('PRIMARY');
  const [error, setError] = useState<string | null>(null);
  const save = useEncounterAction(
    e.id,
    (b: object) => apiFetch(`/api/v1/encounters/${e.id}/diagnoses`, { method: 'POST', body: b }),
    () => { setDescription(''); setCode(''); },
  );
  const live = e.diagnoses.filter((d) => !d.enteredInError);

  return (
    <Card>
      <Heading>Diagnoses</Heading>
      {live.length === 0 ? <Muted>None recorded.</Muted> : null}
      {live.map((d) => (
        <Text key={d.id} style={{ color: colors.text }}>
          {d.type === 'PRIMARY' ? '● ' : '○ '}{d.description}{d.code ? ` (${d.code})` : ''}
        </Text>
      ))}
      {canAdd ? (
        <>
          <TextField label="Diagnosis" value={description} onChangeText={setDescription} />
          <TextField label="ICD-10 code (optional)" value={code} onChangeText={(t) => setCode(t.toUpperCase())} autoCapitalize="characters" />
          <Chips value={type} onChange={setType} options={[{ value: 'PRIMARY', label: 'Primary' }, { value: 'SECONDARY', label: 'Secondary' }]} />
          {error ? <Text accessibilityRole="alert" style={{ color: colors.danger }}>{error}</Text> : null}
          {save.isError ? <ErrorBanner message={save.error.message} /> : null}
          <Button
            label="Add diagnosis"
            loading={save.isPending}
            onPress={() => {
              const p = diagnosisSchema.safeParse({ description, code: code || undefined, type });
              if (!p.success) return setError(p.error.issues[0].message);
              setError(null);
              save.mutate(p.data);
            }}
          />
        </>
      ) : null}
    </Card>
  );
}

function PrescriptionSection({ e, canAdd }: { e: Encounter; canAdd: boolean }) {
  const blank = { medicineName: '', dose: '', frequency: '', durationDays: '', quantity: '' };
  const [draft, setDraft] = useState(blank);
  const [items, setItems] = useState<ReturnType<typeof rxItemSchema.parse>[]>([]);
  const [error, setError] = useState<string | null>(null);
  const save = useEncounterAction(
    e.id,
    () => apiFetch(`/api/v1/encounters/${e.id}/prescriptions`, { method: 'POST', body: { items } }),
    () => setItems([]),
  );

  return (
    <Card>
      <Heading>Prescriptions</Heading>
      {e.prescriptions.length === 0 ? <Muted>None written.</Muted> : null}
      {e.prescriptions.map((rx) => (
        <View key={rx.id}>
          <Muted>{rx.status.replace('_', ' ')}</Muted>
          {rx.items.map((i) => (
            <Text key={i.id} style={{ color: colors.text }}>
              {i.medicineName} · {i.dose} · {i.frequency} · {i.durationDays}d · qty {i.quantity}
            </Text>
          ))}
        </View>
      ))}
      {canAdd ? (
        <>
          <Muted>New prescription{items.length ? ` (${items.length} item${items.length > 1 ? 's' : ''} pending)` : ''}</Muted>
          {items.map((i, idx) => <Text key={idx} style={{ color: colors.text }}>+ {i.medicineName} · qty {i.quantity}</Text>)}
          {(['medicineName', 'dose', 'frequency', 'durationDays', 'quantity'] as const).map((k) => (
            <TextField
              key={k}
              label={{ medicineName: 'Medicine', dose: 'Dose (e.g. 500 mg)', frequency: 'Frequency (e.g. TID)', durationDays: 'Days', quantity: 'Total quantity' }[k]}
              keyboardType={k === 'durationDays' || k === 'quantity' ? 'number-pad' : 'default'}
              value={draft[k]}
              onChangeText={(t) => setDraft((d) => ({ ...d, [k]: t }))}
            />
          ))}
          {error ? <Text accessibilityRole="alert" style={{ color: colors.danger }}>{error}</Text> : null}
          <Button
            label="Add medicine to list"
            variant="secondary"
            onPress={() => {
              const p = rxItemSchema.safeParse(draft);
              if (!p.success) return setError(p.error.issues[0].message);
              setError(null);
              setItems((s) => [...s, p.data]);
              setDraft(blank);
            }}
          />
          {save.isError ? <ErrorBanner message={save.error.message} /> : null}
          <Button label="Save prescription" disabled={items.length === 0} loading={save.isPending} onPress={() => save.mutate(undefined)} />
        </>
      ) : null}
    </Card>
  );
}

function LabSection({ e, canOrder }: { e: Encounter; canOrder: boolean }) {
  const [test, setTest] = useState('');
  const save = useEncounterAction(
    e.id,
    () => apiFetch('/api/v1/lab-orders', { method: 'POST', body: { encounterId: e.id, tests: [{ testName: test.trim() }] } }),
    () => setTest(''),
  );
  return (
    <Card>
      <Heading>Laboratory</Heading>
      {e.labOrders.length === 0 ? <Muted>No tests ordered.</Muted> : null}
      {e.labOrders.map((o) => (
        <View key={o.id}>
          <Text style={{ color: colors.text }}>{o.testName} · {o.status.replace(/_/g, ' ').toLowerCase()}</Text>
          {o.results[0] ? (
            <Text style={{ color: o.results[0].flag === 'CRITICAL' ? colors.danger : colors.text }}>
              Result: {o.results[0].value} {o.results[0].unit ?? ''} {o.results[0].flag ? `(${o.results[0].flag})` : ''}
            </Text>
          ) : o.status !== 'APPROVED' && o.status !== 'CANCELLED' ? (
            <Muted>Result will appear here once approved by the laboratory.</Muted>
          ) : null}
        </View>
      ))}
      {canOrder ? (
        <>
          <TextField label="Order a test" value={test} onChangeText={setTest} />
          {save.isError ? <ErrorBanner message={save.error.message} /> : null}
          <Button label="Order test" disabled={test.trim().length < 2} loading={save.isPending} onPress={() => save.mutate(undefined)} />
        </>
      ) : null}
    </Card>
  );
}

function CompleteSection({ e, onDone }: { e: Encounter; onDone: () => void }) {
  const [followUp, setFollowUp] = useState('');
  const hasDiagnosis = e.diagnoses.some((d) => !d.enteredInError);
  const complete = useEncounterAction(
    e.id,
    () => apiFetch(`/api/v1/encounters/${e.id}/complete`, { method: 'POST', body: { followUpInstructions: followUp.trim() || undefined } }),
    onDone,
  );
  return (
    <Card>
      <Heading>Finish consultation</Heading>
      <TextField label="Follow-up instructions (optional)" value={followUp} onChangeText={setFollowUp} multiline />
      {!hasDiagnosis ? <Muted>Record at least one diagnosis first.</Muted> : null}
      {complete.isError ? (
        <ErrorBanner message={complete.error instanceof ApiError ? complete.error.message : 'Could not complete'} />
      ) : null}
      <Button
        label="Complete encounter"
        disabled={!hasDiagnosis}
        loading={complete.isPending}
        onPress={() =>
          Alert.alert('Complete this encounter?', 'The record will be closed. Later corrections are made as amendments.', [
            { text: 'Back', style: 'cancel' },
            { text: 'Complete', onPress: () => complete.mutate(undefined) },
          ])
        }
      />
    </Card>
  );
}

