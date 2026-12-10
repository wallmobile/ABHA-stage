'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle } from 'lucide-react';
import { useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { Field, Input, Select } from '@/components/ui/form';
import { Modal } from '@/components/ui/modal';
import { ErrorState, Skeleton } from '@/components/ui/states';
import { useToast } from '@/components/ui/toast';
import { apiRequest } from '@/lib/client-api';
import { formatDate } from '@/lib/format';

type Status = 'ACTIVE' | 'RESOLVED' | 'ENTERED_IN_ERROR';
interface Allergy {
  id: string; substance: string; category: string; reaction: string | null; severity: string | null; criticality: string;
  status: Status; note: string | null; recordedAt: string; supersededAt: string | null; amendmentReason: string | null;
}
interface HistoryEntry {
  id: string; kind: string; description: string; onset: string | null; relationship: string | null; status: Status;
  note: string | null; recordedAt: string; supersededAt: string | null; amendmentReason: string | null;
}
interface Emr { allergies: Allergy[]; conditions: HistoryEntry[]; surgeries: HistoryEntry[]; familyHistory: HistoryEntry[]; medications: HistoryEntry[] }

const label = (v: string) => v.charAt(0) + v.slice(1).toLowerCase().replace(/_/g, ' ');
const STATUS_TONE = { ACTIVE: 'info', RESOLVED: 'neutral', ENTERED_IN_ERROR: 'danger' } as const;

function AddAllergy({ patientId, onDone }: { patientId: string; onDone: () => void }) {
  const [f, setF] = useState({ substance: '', category: 'MEDICATION', reaction: '', severity: '', criticality: 'UNABLE_TO_ASSESS' });
  const save = useSave(patientId, () => apiRequest(`patients/${patientId}/allergies`, {
    method: 'POST', body: { ...f, reaction: f.reaction || undefined, severity: f.severity || undefined },
  }), onDone);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });
  return (
    <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
      <Field label="Substance" htmlFor="aSub"><Input id="aSub" value={f.substance} onChange={set('substance')} /></Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Type" htmlFor="aCat">
          <Select id="aCat" value={f.category} onChange={set('category')}>
            {['MEDICATION', 'FOOD', 'ENVIRONMENT', 'BIOLOGIC'].map((c) => <option key={c} value={c}>{label(c)}</option>)}
          </Select>
        </Field>
        <Field label="Reaction (optional)" htmlFor="aReact"><Input id="aReact" value={f.reaction} onChange={set('reaction')} /></Field>
        <Field label="Severity" htmlFor="aSev">
          <Select id="aSev" value={f.severity} onChange={set('severity')}>
            <option value="">Not known</option>
            {['MILD', 'MODERATE', 'SEVERE'].map((c) => <option key={c} value={c}>{label(c)}</option>)}
          </Select>
        </Field>
        <Field label="Risk of serious reaction" htmlFor="aCrit">
          <Select id="aCrit" value={f.criticality} onChange={set('criticality')}>
            <option value="HIGH">High</option><option value="LOW">Low</option><option value="UNABLE_TO_ASSESS">Unable to assess</option>
          </Select>
        </Field>
      </div>
      <Button type="submit" loading={save.isPending} disabled={f.substance.trim().length < 2}>Add allergy</Button>
    </form>
  );
}

function AddHistory({ patientId, onDone }: { patientId: string; onDone: () => void }) {
  const [f, setF] = useState({ kind: 'CONDITION', description: '', onset: '', relationship: '', status: 'ACTIVE' });
  const save = useSave(patientId, () => apiRequest(`patients/${patientId}/history`, {
    method: 'POST',
    body: { ...f, onset: f.onset || undefined, relationship: f.kind === 'FAMILY' ? f.relationship : undefined },
  }), onDone);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });
  const ready = f.description.trim().length >= 2 && (f.kind !== 'FAMILY' || f.relationship.trim().length >= 2);
  return (
    <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Section" htmlFor="hKind">
          <Select id="hKind" value={f.kind} onChange={set('kind')}>
            <option value="CONDITION">Medical condition</option><option value="SURGERY">Past surgery</option>
            <option value="FAMILY">Family history</option><option value="MEDICATION">Medication history</option>
          </Select>
        </Field>
        <Field label="Status" htmlFor="hStatus">
          <Select id="hStatus" value={f.status} onChange={set('status')}>
            <option value="ACTIVE">{f.kind === 'MEDICATION' ? 'Currently taking' : 'Active'}</option>
            <option value="RESOLVED">{f.kind === 'MEDICATION' ? 'Stopped' : 'Resolved'}</option>
          </Select>
        </Field>
      </div>
      <Field label="Description" htmlFor="hDesc"><Input id="hDesc" value={f.description} onChange={set('description')} /></Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Since / when (optional)" htmlFor="hOnset" hint="For example: 2015, childhood"><Input id="hOnset" value={f.onset} onChange={set('onset')} /></Field>
        {f.kind === 'FAMILY' ? <Field label="Relative" htmlFor="hRel" hint="For example: Father"><Input id="hRel" value={f.relationship} onChange={set('relationship')} /></Field> : null}
      </div>
      <Button type="submit" loading={save.isPending} disabled={!ready}>Add entry</Button>
    </form>
  );
}

/** Corrections create a new version with a reason; the earlier one stays visible under "show changes". */
function Amend({ target, onDone }: { target: { kind: 'allergy' | 'history'; id: string; status: Status; patientId: string }; onDone: () => void }) {
  const [status, setStatus] = useState<Status>(target.status);
  const [note, setNote] = useState('');
  const [reason, setReason] = useState('');
  const save = useSave(target.patientId, () => apiRequest(`${target.kind === 'allergy' ? 'allergies' : 'history'}/${target.id}/amend`, {
    method: 'POST', body: { status: status !== target.status ? status : undefined, note: note || undefined, reason },
  }), onDone);
  return (
    <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
      <Field label="Status" htmlFor="mStatus">
        <Select id="mStatus" value={status} onChange={(e) => setStatus(e.target.value as Status)}>
          <option value="ACTIVE">Active</option><option value="RESOLVED">Resolved</option><option value="ENTERED_IN_ERROR">Entered in error</option>
        </Select>
      </Field>
      <Field label="Note (optional)" htmlFor="mNote"><Input id="mNote" value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      <Field label="Reason for the change" htmlFor="mReason"><Input id="mReason" value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      <Button type="submit" loading={save.isPending} disabled={reason.trim().length < 5 || (status === target.status && !note.trim())}>Save correction</Button>
    </form>
  );
}

function useSave(patientId: string, fn: () => Promise<unknown>, onDone: () => void) {
  const toast = useToast();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => {
      toast.success('Saved');
      void qc.invalidateQueries({ queryKey: ['emr', patientId] });
      onDone();
    },
    onError: (e: Error) => toast.error(e.message),
  });
}

/** Allergies and history for one patient. Shown to clinical staff; recording needs emr:history:record. */
export function PatientEmr({ patientId, canRecord }: { patientId: string; canRecord: boolean }) {
  const [showChanges, setShowChanges] = useState(false);
  const [modal, setModal] = useState<'allergy' | 'history' | null>(null);
  const [amend, setAmend] = useState<{ kind: 'allergy' | 'history'; id: string; status: Status; patientId: string } | null>(null);
  const q = useQuery({
    queryKey: ['emr', patientId, showChanges],
    queryFn: () => apiRequest<Emr>(`patients/${patientId}/emr`, { query: { includeHistory: showChanges || undefined } }),
  });

  if (q.isError) return <Card className="mt-4"><ErrorState message={(q.error as Error).message} onRetry={() => void q.refetch()} /></Card>;
  if (!q.data) return <Skeleton className="mt-4 h-40" />;
  const d = q.data;
  const activeHighRisk = d.allergies.filter((a) => !a.supersededAt && a.status === 'ACTIVE' && (a.criticality === 'HIGH' || a.severity === 'SEVERE'));

  const row = (kind: 'allergy' | 'history', item: Allergy | HistoryEntry, main: string, detail: string) => (
    <li key={item.id} className={`flex flex-wrap items-start justify-between gap-2 py-2 text-sm ${item.supersededAt ? 'opacity-60' : ''}`}>
      <div>
        <p className={item.status === 'ENTERED_IN_ERROR' ? 'line-through' : 'font-medium'}>{main}</p>
        <p className="text-xs text-muted">
          {detail}{detail ? ' · ' : ''}recorded {formatDate(item.recordedAt)}
          {item.supersededAt ? ' · replaced' : ''}{item.amendmentReason ? ` · change: ${item.amendmentReason}` : ''}
        </p>
      </div>
      <div className="flex items-center gap-2">
        <Badge tone={STATUS_TONE[item.status]}>{label(item.status)}</Badge>
        {canRecord && !item.supersededAt ? (
          <Button size="sm" variant="ghost" onClick={() => setAmend({ kind, id: item.id, status: item.status, patientId })}>Correct</Button>
        ) : null}
      </div>
    </li>
  );
  const section = (title: string, items: HistoryEntry[], detail: (h: HistoryEntry) => string) => (
    <div>
      <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">{title}</p>
      {items.length === 0 ? <p className="text-sm text-muted">None recorded</p> : <ul className="divide-y divide-line">{items.map((h) => row('history', h, h.description, detail(h)))}</ul>}
    </div>
  );

  return (
    <Card className="mt-4">
      <CardHeader
        title="Allergies and history"
        action={
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="ghost" onClick={() => setShowChanges((v) => !v)}>{showChanges ? 'Hide changes' : 'Show changes'}</Button>
            {canRecord ? <Button size="sm" variant="secondary" onClick={() => setModal('allergy')}>Add allergy</Button> : null}
            {canRecord ? <Button size="sm" variant="secondary" onClick={() => setModal('history')}>Add history</Button> : null}
          </div>
        }
      />
      <div className="space-y-4 p-5">
        {activeHighRisk.length ? (
          <p role="alert" className="flex items-center gap-2 rounded-lg bg-danger-soft p-3 text-sm font-medium text-red-800">
            <AlertTriangle className="h-4 w-4" aria-hidden /> High-risk allergy: {activeHighRisk.map((a) => a.substance).join(', ')}
          </p>
        ) : null}
        <div>
          <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">Allergies</p>
          {d.allergies.length === 0 ? <p className="text-sm text-muted">No known allergies recorded</p> : (
            <ul className="divide-y divide-line">
              {d.allergies.map((a) => row('allergy', a, a.substance,
                [label(a.category), a.reaction, a.severity ? label(a.severity) : null, a.criticality === 'HIGH' ? 'high risk' : null].filter(Boolean).join(' · ')))}
            </ul>
          )}
        </div>
        {section('Medical conditions', d.conditions, (h) => (h.onset ? `since ${h.onset}` : ''))}
        {section('Past surgeries', d.surgeries, (h) => h.onset ?? '')}
        {section('Family history', d.familyHistory, (h) => label(h.relationship ?? ''))}
        {section('Medication history', d.medications, (h) => (h.status === 'ACTIVE' ? 'currently taking' : 'stopped'))}
      </div>
      <Modal open={modal === 'allergy'} onClose={() => setModal(null)} title="Add allergy">
        {modal === 'allergy' ? <AddAllergy patientId={patientId} onDone={() => setModal(null)} /> : null}
      </Modal>
      <Modal open={modal === 'history'} onClose={() => setModal(null)} title="Add history">
        {modal === 'history' ? <AddHistory patientId={patientId} onDone={() => setModal(null)} /> : null}
      </Modal>
      <Modal open={!!amend} onClose={() => setAmend(null)} title="Correct entry">
        {amend ? <Amend target={amend} onDone={() => setAmend(null)} /> : null}
      </Modal>
    </Card>
  );
}
