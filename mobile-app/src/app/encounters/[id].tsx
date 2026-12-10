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
import { CATEGORY_OPTIONS, LabResultView, type DiagnosticCategory, type LabResultData } from '../../features/lab/LabResult';
import {
  complaintsText, diagnosisSchema, howToTake, parseComplaints, ROUTE_OPTIONS, rxItemSchema, TIMING_OPTIONS, vitalsPayload, vitalsSchema,
  type RxItem as RxLine,
} from '../../features/clinical/schemas';
import { colors, spacing } from '../../theme/tokens';
import { calendarDate } from '../../features/appointments/time';

interface Vital { id: string; recordedAt: string; systolic?: number; diastolic?: number; pulse?: number; spo2?: number; temperatureC?: number; weightKg?: number; heightCm?: number; bmi?: number | null; voidedAt: string | null }
interface Consultation { id: string; chiefComplaints: { complaint: string; duration?: string }[]; symptoms: string | null; examination: string | null; observations: string | null; treatmentPlan: string | null }
interface Allergy { id: string; substance: string; category: string; reaction: string | null; severity: string | null; criticality: string; status: string }
interface Note { id: string; kind: string; text: string; supersedesId: string | null; authorId: string }
interface Diagnosis { id: string; description: string; code: string | null; type: string; enteredInError: boolean }
interface RxItem { id: string; medicineName: string; dose: string; frequency: string; durationDays: number; quantity: number; instructions?: string | null; route?: string | null; timing?: string | null }
interface Rx { id: string; status: string; items: RxItem[]; version?: number; advice?: string | null; supersededAt?: string | null; amendmentReason?: string | null; cancelReason?: string | null }
interface Lab { id: string; testName: string; category?: DiagnosticCategory; status: string; results: LabResultData[]; attachments?: { id: string }[] }
interface Encounter {
  id: string;
  department?: { id: string; name: string } | null;
  status: 'OPEN' | 'COMPLETED';
  doctorId: string;
  patient: { id: string; fullName: string; uhid: string; dateOfBirth: string; gender: string };
  consultation?: Consultation | null;
  vitals: Vital[];
  notes: Note[];
  diagnoses: Diagnosis[];
  prescriptions: Rx[];
  labOrders: Lab[];
}

const VITAL_FIELDS = [
  ['systolic', 'Systolic (mmHg)'], ['diastolic', 'Diastolic (mmHg)'], ['pulse', 'Pulse (/min)'],
  ['spo2', 'SpO2 (%)'], ['temperatureC', 'Temp (°C)'], ['weightKg', 'Weight (kg)'], ['heightCm', 'Height (cm)'],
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
        {e.patient.uhid} · {e.patient.gender} · DOB {calendarDate(e.patient.dateOfBirth)} · {open ? 'Open' : 'Completed'}
      </Muted>
      {!open ? <Muted>This record is closed. Corrections are made as amendments and are kept in the history.</Muted> : null}

      <AllergiesSection e={e} canRecord={can('emr:history:record')} />
      <VitalsSection e={e} canRecord={open && can('vitals:record')} />
      <FindingsSection e={e} canEdit={isOwnerDoctor && can('encounter:manage')} />
      <NotesSection e={e} canDoctor={open && isOwnerDoctor && can('encounter:manage')} canNurse={open && can('nursing:note')} />
      <DiagnosesSection e={e} canAdd={open && isOwnerDoctor && can('diagnosis:record')} />
      <PrescriptionSection e={e} canWrite={open && isOwnerDoctor && can('prescription:create')} canRevise={isOwnerDoctor && can('prescription:create')} />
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
            v.spo2 ? `SpO2 ${v.spo2}%` : null, v.temperatureC ? `${v.temperatureC}°C` : null, v.weightKg ? `${v.weightKg} kg` : null,
            v.heightCm ? `${v.heightCm} cm` : null, v.bmi ? `BMI ${v.bmi}` : null]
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

type RxMode = { kind: 'new' } | { kind: 'draft'; id: string } | { kind: 'revise'; id: string; version: number };

const statusLabel = (rx: Rx) =>
  rx.status === 'DRAFT' ? 'Draft: not sent to the pharmacy'
    : rx.supersededAt ? 'Replaced by a revision'
      : rx.status.replace('_', ' ').toLowerCase();

/**
 * Write, save as draft, issue and revise prescriptions. Drafts stay with the doctor until issued; a revision
 * (allowed until anything is dispensed, also after the visit is closed) replaces the old version with a reason.
 */
function PrescriptionSection({ e, canWrite, canRevise }: { e: Encounter; canWrite: boolean; canRevise: boolean }) {
  const blank = { medicineName: '', dose: '', frequency: '', durationDays: '', quantity: '', instructions: '', route: '', timing: '' };
  const [entry, setEntry] = useState(blank);
  const [items, setItems] = useState<RxLine[]>([]);
  const [advice, setAdvice] = useState('');
  const [reason, setReason] = useState('');
  const [mode, setMode] = useState<RxMode>({ kind: 'new' });
  const [error, setError] = useState<string | null>(null);
  const reset = () => {
    setItems([]);
    setAdvice('');
    setReason('');
    setEntry(blank);
    setMode({ kind: 'new' });
  };
  const body = () => ({ items, advice: advice.trim() || undefined });
  const save = useEncounterAction(
    e.id,
    async (action: 'draft' | 'issue' | 'discard' | 'revise') => {
      if (mode.kind === 'revise') {
        return apiFetch(`/api/v1/prescriptions/${mode.id}/revise`, { method: 'POST', body: { items, advice: advice.trim(), reason: reason.trim() } });
      }
      if (mode.kind === 'draft') {
        if (action === 'discard') return apiFetch(`/api/v1/prescriptions/${mode.id}/draft`, { method: 'DELETE' });
        await apiFetch(`/api/v1/prescriptions/${mode.id}/draft`, { method: 'PUT', body: body() });
        if (action === 'issue') await apiFetch(`/api/v1/prescriptions/${mode.id}/issue`, { method: 'POST' });
        return null;
      }
      return apiFetch(`/api/v1/encounters/${e.id}/prescriptions`, { method: 'POST', body: { ...body(), draft: action === 'draft' } });
    },
    reset,
  );
  const load = (rx: Rx, next: RxMode) => {
    setItems(rx.items.map((i) => ({
      medicineName: i.medicineName, dose: i.dose, frequency: i.frequency, durationDays: i.durationDays, quantity: i.quantity,
      instructions: i.instructions ?? undefined, route: (i.route ?? undefined) as RxLine['route'], timing: (i.timing ?? undefined) as RxLine['timing'],
    })));
    setAdvice(rx.advice ?? '');
    setReason('');
    setError(null);
    setMode(next);
  };
  const editing = mode.kind === 'revise' || canWrite;
  const hasDraft = e.prescriptions.some((rx) => rx.status === 'DRAFT');

  return (
    <Card>
      <Heading>Prescriptions</Heading>
      {e.prescriptions.length === 0 ? <Muted>None written.</Muted> : null}
      {e.prescriptions.map((rx) => (
        <View key={rx.id} style={{ gap: spacing.xs, opacity: rx.status === 'CANCELLED' ? 0.6 : 1 }}>
          <Muted>{statusLabel(rx)}{rx.version && rx.version > 1 ? ` · version ${rx.version}` : ''}</Muted>
          {rx.items.map((i) => (
            <Text key={i.id} style={{ color: colors.text }}>
              {i.medicineName} · {i.dose} · {i.frequency} · {i.durationDays}d · qty {i.quantity}
              {howToTake(i.route, i.timing) ? ` · ${howToTake(i.route, i.timing)}` : ''}
            </Text>
          ))}
          {rx.advice ? <Muted>Advice: {rx.advice}</Muted> : null}
          {rx.amendmentReason ? <Muted>Revised: {rx.amendmentReason}</Muted> : null}
          {rx.status === 'CANCELLED' && !rx.supersededAt && rx.cancelReason ? <Muted>Cancelled: {rx.cancelReason}</Muted> : null}
          {canWrite && rx.status === 'DRAFT' && mode.kind === 'new' ? (
            <Button label="Continue draft" variant="secondary" onPress={() => load(rx, { kind: 'draft', id: rx.id })} />
          ) : null}
          {canRevise && rx.status === 'ACTIVE' && !rx.supersededAt && mode.kind === 'new' ? (
            <Button label="Revise" variant="secondary" onPress={() => load(rx, { kind: 'revise', id: rx.id, version: rx.version ?? 1 })} />
          ) : null}
        </View>
      ))}
      {editing ? (
        <View style={{ gap: spacing.sm }}>
          <Muted>
            {mode.kind === 'revise' ? `Revising version ${mode.version}` : mode.kind === 'draft' ? 'Editing draft' : 'New prescription'}
            {items.length ? ` (${items.length} medicine${items.length > 1 ? 's' : ''})` : ''}
          </Muted>
          {mode.kind === 'new' && hasDraft ? <Muted>There is a saved draft above; continue it or write a new one.</Muted> : null}
          {items.map((i, idx) => (
            <View key={`${idx}-${i.medicineName}`} style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm }}>
              <Text style={{ color: colors.text, flex: 1 }}>
                {idx + 1}. {i.medicineName} · {i.dose} · {i.frequency} · {i.durationDays}d · qty {i.quantity}
                {howToTake(i.route, i.timing) ? ` · ${howToTake(i.route, i.timing)}` : ''}
              </Text>
              <Button label="Remove" variant="secondary" onPress={() => setItems((s) => s.filter((_, n) => n !== idx))} />
            </View>
          ))}
          {(['medicineName', 'dose', 'frequency', 'durationDays', 'quantity', 'instructions'] as const).map((k) => (
            <TextField
              key={k}
              label={{ medicineName: 'Medicine', dose: 'Dose (e.g. 500 mg)', frequency: 'Frequency (e.g. TID)', durationDays: 'Days', quantity: 'Total quantity', instructions: 'Instructions (optional)' }[k]}
              keyboardType={k === 'durationDays' || k === 'quantity' ? 'number-pad' : 'default'}
              value={entry[k]}
              onChangeText={(t) => setEntry((d) => ({ ...d, [k]: t }))}
            />
          ))}
          <Muted>How it is taken</Muted>
          <Chips options={ROUTE_OPTIONS} value={entry.route as (typeof ROUTE_OPTIONS)[number]['value']} onChange={(v) => setEntry((d) => ({ ...d, route: v }))} />
          <Muted>When</Muted>
          <Chips options={TIMING_OPTIONS} value={entry.timing as (typeof TIMING_OPTIONS)[number]['value']} onChange={(v) => setEntry((d) => ({ ...d, timing: v }))} />
          {error ? <Text accessibilityRole="alert" style={{ color: colors.danger }}>{error}</Text> : null}
          <Button
            label="Add medicine to list"
            variant="secondary"
            onPress={() => {
              const p = rxItemSchema.safeParse(entry);
              if (!p.success) return setError(p.error.issues[0].message);
              if (items.length >= 20) return setError('At most 20 medicines on one prescription');
              setError(null);
              setItems((s) => [...s, p.data]);
              setEntry(blank);
            }}
          />
          <TextField label="Advice to the patient (optional)" value={advice} onChangeText={setAdvice} multiline />
          {mode.kind === 'revise' ? <TextField label="Reason for the revision" value={reason} onChangeText={setReason} /> : null}
          {save.isError ? <ErrorBanner message={save.error.message} /> : null}
          {mode.kind === 'revise' ? (
            <Button label="Save revision" disabled={items.length === 0 || reason.trim().length < 5} loading={save.isPending} onPress={() => save.mutate('revise')} />
          ) : (
            <>
              <Button label="Issue prescription" disabled={items.length === 0} loading={save.isPending} onPress={() => save.mutate('issue')} />
              <Button label={mode.kind === 'draft' ? 'Save draft' : 'Save as draft'} variant="secondary" disabled={items.length === 0 || save.isPending} onPress={() => save.mutate('draft')} />
            </>
          )}
          {mode.kind === 'draft' ? (
            <Button
              label="Discard draft"
              variant="danger"
              disabled={save.isPending}
              onPress={() => Alert.alert('Discard this draft?', 'The draft prescription will be deleted.', [
                { text: 'Keep', style: 'cancel' },
                { text: 'Discard', style: 'destructive', onPress: () => save.mutate('discard') },
              ])}
            />
          ) : null}
          {mode.kind !== 'new' ? <Button label="Close without saving" variant="secondary" onPress={reset} /> : null}
        </View>
      ) : null}
    </Card>
  );
}

function LabSection({ e, canOrder }: { e: Encounter; canOrder: boolean }) {
  const [test, setTest] = useState('');
  const [category, setCategory] = useState<DiagnosticCategory>('LABORATORY');
  const save = useEncounterAction(
    e.id,
    () => apiFetch('/api/v1/lab-orders', { method: 'POST', body: { encounterId: e.id, tests: [{ testName: test.trim(), category }] } }),
    () => setTest(''),
  );
  return (
    <Card>
      <Heading>Investigations</Heading>
      {e.labOrders.length === 0 ? <Muted>No tests ordered.</Muted> : null}
      {e.labOrders.map((o) => (
        <View key={o.id}>
          <Text style={{ color: colors.text }}>
            {o.testName}{o.category === 'IMAGING' ? ' (imaging)' : ''} · {o.status.replace(/_/g, ' ').toLowerCase()}
          </Text>
          {o.results[0] ? (
            <LabResultView r={o.results[0]} files={o.attachments?.length} />
          ) : o.status !== 'APPROVED' && o.status !== 'CANCELLED' ? (
            <Muted>Result will appear here once approved by the laboratory.</Muted>
          ) : null}
        </View>
      ))}
      {canOrder ? (
        <>
          <Chips options={CATEGORY_OPTIONS} value={category} onChange={setCategory} />
          <TextField label={category === 'IMAGING' ? 'Order a scan (e.g. X-ray chest PA)' : 'Order a test'} value={test} onChangeText={setTest} />
          {save.isError ? <ErrorBanner message={save.error.message} /> : null}
          <Button label="Order test" disabled={test.trim().length < 2} loading={save.isPending} onPress={() => save.mutate(undefined)} />
        </>
      ) : null}
    </Card>
  );
}

interface Issue { code: string; message: string }
interface CompletionCheck { ready: boolean; blockers: Issue[]; warnings: Issue[] }

function CompleteSection({ e, onDone }: { e: Encounter; onDone: () => void }) {
  const { facility } = useAuth();
  const [followUp, setFollowUp] = useState('');
  const [department, setDepartment] = useState<string | null>(e.department?.id ?? null);
  // Same rules the server applies on completion. Keyed under the encounter so every edit above refreshes it.
  const check = useQuery({
    queryKey: ['encounter', e.id, 'completion-check'],
    queryFn: ({ signal }) => apiFetch<CompletionCheck>(`/api/v1/encounters/${e.id}/completion-check`, { signal }),
  });
  const departments = useQuery({
    queryKey: ['departments', facility?.id],
    enabled: !!facility && !e.department,
    queryFn: ({ signal }) => apiFetch<{ items: { id: string; name: string }[] }>(`/api/v1/departments?facilityId=${facility!.id}`, { signal }),
  });
  const complete = useEncounterAction(
    e.id,
    () =>
      apiFetch(`/api/v1/encounters/${e.id}/complete`, {
        method: 'POST',
        body: { followUpInstructions: followUp.trim() || undefined, departmentId: e.department ? undefined : department ?? undefined },
      }),
    onDone,
  );
  const blockers = check.data?.blockers ?? [];
  // The department picker below replaces this warning, so it is not repeated.
  const warnings = (check.data?.warnings ?? []).filter((w) => w.code !== 'NO_DEPARTMENT');
  return (
    <Card>
      <Heading>Finish consultation</Heading>
      {e.department ? <Muted>Department: {e.department.name}</Muted> : null}
      {!e.department && departments.data?.items.length ? (
        <View style={{ gap: spacing.xs }}>
          <Muted>Department (optional)</Muted>
          <Chips
            options={departments.data.items.map((d) => ({ value: d.id, label: d.name }))}
            value={department}
            onChange={(v) => setDepartment((cur) => (cur === v ? null : v))}
          />
        </View>
      ) : null}
      <TextField label="Follow-up instructions (optional)" value={followUp} onChangeText={setFollowUp} multiline />
      {blockers.map((b) => <ErrorBanner key={b.code} message={b.message} />)}
      {warnings.length ? (
        <View style={{ gap: spacing.xs }}>
          <Muted>Not recorded (you can still complete):</Muted>
          {warnings.map((w) => <Text key={w.code} style={{ color: colors.warning }}>• {w.message}</Text>)}
        </View>
      ) : null}
      {complete.isError ? (
        <ErrorBanner message={complete.error instanceof ApiError ? complete.error.message : 'Could not complete'} />
      ) : null}
      <Button
        label="Complete encounter"
        disabled={check.isPending || blockers.length > 0}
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

const CATEGORIES = [
  { value: 'MEDICATION', label: 'Medicine' }, { value: 'FOOD', label: 'Food' },
  { value: 'ENVIRONMENT', label: 'Environment' }, { value: 'BIOLOGIC', label: 'Biologic' },
] as const;

/** Allergies first: they matter before anything is prescribed. Patient-level, so shown even on closed records. */
function AllergiesSection({ e, canRecord }: { e: Encounter; canRecord: boolean }) {
  const qc = useQueryClient();
  const emr = useQuery({
    queryKey: ['emr', e.patient.id],
    queryFn: ({ signal }) => apiFetch<{ allergies: Allergy[]; conditions: { id: string; description: string; status: string }[] }>(`/api/v1/patients/${e.patient.id}/emr`, { signal }),
  });
  const [substance, setSubstance] = useState('');
  const [category, setCategory] = useState<(typeof CATEGORIES)[number]['value'] | null>('MEDICATION');
  const [reaction, setReaction] = useState('');
  const add = useMutation({
    mutationFn: () => apiFetch(`/api/v1/patients/${e.patient.id}/allergies`, {
      method: 'POST', body: { substance: substance.trim(), category, reaction: reaction.trim() || undefined, encounterId: e.id },
    }),
    onSuccess: async () => {
      setSubstance('');
      setReaction('');
      await qc.invalidateQueries({ queryKey: ['emr', e.patient.id] });
    },
  });
  const active = emr.data?.allergies.filter((a) => a.status === 'ACTIVE') ?? [];
  const conditions = emr.data?.conditions.filter((c) => c.status === 'ACTIVE') ?? [];

  return (
    <Card>
      <Heading>Allergies and conditions</Heading>
      {emr.isPending ? <Muted>Loading…</Muted> : null}
      {emr.isError ? <ErrorBanner message={emr.error.message} onRetry={() => emr.refetch()} /> : null}
      {emr.data && active.length === 0 ? <Muted>No known allergies recorded.</Muted> : null}
      {active.map((a) => (
        <Text key={a.id} accessibilityRole={a.criticality === 'HIGH' ? 'alert' : undefined}
          style={{ color: a.criticality === 'HIGH' || a.severity === 'SEVERE' ? colors.danger : colors.text, fontWeight: '600' }}>
          {a.substance}{a.reaction ? ` (${a.reaction})` : ''}{a.criticality === 'HIGH' ? ' · high risk' : ''}
        </Text>
      ))}
      {conditions.length ? <Muted>Conditions: {conditions.map((c) => c.description).join(', ')}</Muted> : null}
      {canRecord ? (
        <View style={{ gap: spacing.sm }}>
          <TextField label="New allergy: substance" value={substance} onChangeText={setSubstance} />
          <Chips options={CATEGORIES} value={category} onChange={setCategory} />
          <TextField label="Reaction (optional)" value={reaction} onChangeText={setReaction} />
          {add.isError ? <ErrorBanner message={add.error.message} /> : null}
          <Button label="Add allergy" loading={add.isPending} disabled={substance.trim().length < 2 || !category} onPress={() => add.mutate()} />
        </View>
      ) : null}
    </Card>
  );
}

/** Chief complaints, examination and plan. Editing a completed consultation is an amendment and needs a reason. */
function FindingsSection({ e, canEdit }: { e: Encounter; canEdit: boolean }) {
  const c = e.consultation ?? null;
  const [editing, setEditing] = useState(false);
  const [complaints, setComplaints] = useState('');
  const [symptoms, setSymptoms] = useState('');
  const [examination, setExamination] = useState('');
  const [plan, setPlan] = useState('');
  const [reason, setReason] = useState('');
  const open = e.status === 'OPEN';
  const parsed = parseComplaints(complaints);
  const save = useEncounterAction(
    e.id,
    () => apiFetch(`/api/v1/encounters/${e.id}/consultation`, {
      method: 'PUT',
      body: {
        chiefComplaints: parsed.complaints,
        symptoms: symptoms || undefined, examination: examination || undefined, treatmentPlan: plan || undefined,
        reason: open ? undefined : reason,
      },
    }),
    () => setEditing(false),
  );
  const startEdit = () => {
    setComplaints(complaintsText(c?.chiefComplaints ?? []));
    setSymptoms(c?.symptoms ?? '');
    setExamination(c?.examination ?? '');
    setPlan(c?.treatmentPlan ?? '');
    setReason('');
    setEditing(true);
  };

  return (
    <Card>
      <Heading>Complaints and examination</Heading>
      {!c && !editing ? <Muted>Not recorded yet.</Muted> : null}
      {c && !editing ? (
        <View style={{ gap: spacing.xs }}>
          {c.chiefComplaints.length ? <Text style={{ color: colors.text }}>Complaints: {c.chiefComplaints.map((x) => (x.duration ? `${x.complaint} (${x.duration})` : x.complaint)).join(', ')}</Text> : null}
          {c.symptoms ? <Text style={{ color: colors.text }}>Symptoms: {c.symptoms}</Text> : null}
          {c.examination ? <Text style={{ color: colors.text }}>Examination: {c.examination}</Text> : null}
          {c.treatmentPlan ? <Text style={{ color: colors.text }}>Plan: {c.treatmentPlan}</Text> : null}
        </View>
      ) : null}
      {canEdit && !editing ? <Button label={c ? (open ? 'Edit findings' : 'Amend findings') : 'Record findings'} variant="secondary" onPress={startEdit} /> : null}
      {editing ? (
        <View style={{ gap: spacing.sm }}>
          <TextField label="Chief complaints (one per line, e.g. Fever - 3 days)" value={complaints} onChangeText={setComplaints} multiline />
          <TextField label="Symptoms" value={symptoms} onChangeText={setSymptoms} multiline />
          <TextField label="Physical examination" value={examination} onChangeText={setExamination} multiline />
          <TextField label="Treatment plan" value={plan} onChangeText={setPlan} multiline />
          {!open ? <TextField label="Reason for the amendment" value={reason} onChangeText={setReason} /> : null}
          {parsed.error ? <ErrorBanner message={parsed.error} /> : null}
          {save.isError ? <ErrorBanner message={save.error.message} /> : null}
          <Button label="Save findings" loading={save.isPending} disabled={!!parsed.error || (!open && reason.trim().length < 5)} onPress={() => save.mutate(undefined)} />
          <Button label="Cancel" variant="secondary" onPress={() => setEditing(false)} />
        </View>
      ) : null}
    </Card>
  );
}
