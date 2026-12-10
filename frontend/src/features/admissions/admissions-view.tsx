'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FileText, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Badge, StatusBadge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, PageHeader } from '@/components/ui/card';
import { DataTable, type Column } from '@/components/ui/data-table';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { ConfirmDialog, Modal } from '@/components/ui/modal';
import { EmptyState, ErrorState, Skeleton } from '@/components/ui/states';
import { useToast } from '@/components/ui/toast';
import { apiRequest } from '@/lib/client-api';
import { formatDate, formatDateTime } from '@/lib/format';
import { useDebounced, useFacilityOptions, useList, type FacilityOption } from '@/lib/hooks';
import type { Patient } from '@/lib/types';

type Disposition = 'ROUTINE' | 'REFERRED' | 'AGAINST_MEDICAL_ADVICE' | 'DECEASED';
type Condition = 'RECOVERED' | 'IMPROVED' | 'UNCHANGED' | 'DETERIORATED';
interface Medication { medicineName: string; dose: string; frequency: string; durationDays?: number | null; route?: string | null; timing?: string | null; instructions?: string | null }
export interface Summary {
  id: string; status: 'DRAFT' | 'FINAL'; version: number; authorId: string; finalizedAt: string | null; supersededAt: string | null; amendmentReason: string | null;
  presentingComplaints: string | null; finalDiagnosis: string | null; hospitalCourse: string | null; procedures: string | null; investigations: string | null;
  conditionAtDischarge: Condition | null; disposition: Disposition | null; medications: Medication[] | null; advice: string | null;
  followUpDate: string | null; followUpInstructions: string | null;
}
export interface Admission {
  id: string; status: 'ADMITTED' | 'DISCHARGED' | 'CANCELLED'; facilityId: string; admittedAt: string; dischargedAt: string | null;
  reason: string; ward: string | null; bed: string | null; cancelReason: string | null; version: number;
  patient: { id: string; uhid: string; fullName: string }; department: { id: string; name: string } | null;
  attendingDoctor: { id: string; fullName: string | null }; currentSummary: { id: string; status: 'DRAFT' | 'FINAL'; version: number } | null;
  summary?: Summary | null; summaryHistory?: Summary[];
}

export const DISPOSITIONS: [Disposition, string][] = [
  ['ROUTINE', 'Discharged home'], ['REFERRED', 'Referred to another facility'], ['AGAINST_MEDICAL_ADVICE', 'Left against medical advice'], ['DECEASED', 'Deceased'],
];
export const CONDITIONS: [Condition, string][] = [['RECOVERED', 'Recovered'], ['IMPROVED', 'Improved'], ['UNCHANGED', 'Unchanged'], ['DETERIORATED', 'Deteriorated']];
const ROUTES: [string, string][] = [
  ['', 'Route'], ['ORAL', 'By mouth'], ['SUBLINGUAL', 'Under the tongue'], ['TOPICAL', 'On the skin'], ['INHALATION', 'Inhaled'], ['NASAL', 'Nose'],
  ['OPHTHALMIC', 'Eye'], ['OTIC', 'Ear'], ['RECTAL', 'Rectal'], ['VAGINAL', 'Vaginal'], ['TRANSDERMAL', 'Skin patch'], ['INTRAVENOUS', 'Intravenous'],
  ['INTRAMUSCULAR', 'Intramuscular'], ['SUBCUTANEOUS', 'Subcutaneous'], ['OTHER', 'Other'],
];
const TIMINGS: [string, string][] = [
  ['', 'When'], ['BEFORE_FOOD', 'Before food'], ['AFTER_FOOD', 'After food'], ['WITH_FOOD', 'With food'], ['EMPTY_STOMACH', 'Empty stomach'],
  ['BEDTIME', 'At bedtime'], ['AS_NEEDED', 'When needed'],
];
const label = (list: [string, string][], v: string | null | undefined) => list.find(([k]) => k === v)?.[1] ?? '';

interface Perms { meId: string; canManage: boolean; canWrite: boolean; canClinical: boolean }

// ---- Admit -------------------------------------------------------------------------------------

function useDoctorsAndDepartments(facilityId: string) {
  const doctors = useQuery({
    queryKey: ['doctors', facilityId], enabled: !!facilityId,
    queryFn: ({ signal }) => apiRequest<{ items: { id: string; fullName: string }[] }>('doctors', { query: { facilityId }, signal }),
  });
  const departments = useQuery({
    queryKey: ['departments', facilityId, 'active'], enabled: !!facilityId,
    queryFn: ({ signal }) => apiRequest<{ items: { id: string; name: string }[] }>('departments', { query: { facilityId }, signal }),
  });
  return { doctors: doctors.data?.items ?? [], departments: departments.data?.items ?? [] };
}

function AdmitForm({ facilityId, onDone }: { facilityId: string; onDone: () => void }) {
  const toast = useToast();
  const [search, setSearch] = useState('');
  const [patient, setPatient] = useState<Patient | null>(null);
  const [doctor, setDoctor] = useState('');
  const [department, setDepartment] = useState('');
  const [reason, setReason] = useState('');
  const [ward, setWard] = useState('');
  const [bed, setBed] = useState('');
  const q = useDebounced(search.trim());
  const patients = useList<Patient>('patients', { q, pageSize: 5 }, !patient && q.length >= 2);
  const { doctors, departments } = useDoctorsAndDepartments(facilityId);
  const save = useMutation({
    mutationFn: () =>
      apiRequest('admissions', {
        method: 'POST',
        body: { patientId: patient!.id, facilityId, attendingDoctorId: doctor, departmentId: department || undefined, reason: reason.trim(), ward: ward.trim() || undefined, bed: bed.trim() || undefined },
      }),
    onSuccess: () => { toast.success('Patient admitted'); onDone(); },
    onError: (e: Error) => toast.error(e.message),
  });
  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
      <Field label="Patient" htmlFor="admPatient">
        {patient ? (
          <div className="flex items-center justify-between rounded-lg border border-line bg-canvas px-3 py-2 text-sm">
            <span><span className="font-medium">{patient.fullName}</span> <code className="text-xs text-muted">{patient.uhid}</code></span>
            <button type="button" className="text-xs font-medium text-primary" onClick={() => { setPatient(null); setSearch(''); }}>Change</button>
          </div>
        ) : (
          <>
            <Input id="admPatient" placeholder="Search by name, UHID or phone" value={search} onChange={(e) => setSearch(e.target.value)} />
            {q.length >= 2 ? (
              <ul className="mt-1 max-h-40 overflow-y-auto rounded-lg border border-line">
                {patients.data?.items.length === 0 ? <li className="px-3 py-2 text-sm text-muted">No patients match.</li> : null}
                {patients.data?.items.map((p) => (
                  <li key={p.id}>
                    <button type="button" className="flex w-full justify-between px-3 py-2 text-left text-sm hover:bg-canvas" onClick={() => setPatient(p)}>
                      <span>{p.fullName}</span><code className="text-xs text-muted">{p.uhid}</code>
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </>
        )}
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Attending doctor" htmlFor="admDoctor">
          <Select id="admDoctor" value={doctor} onChange={(e) => setDoctor(e.target.value)}>
            <option value="">Select doctor</option>
            {doctors.map((d) => <option key={d.id} value={d.id}>{d.fullName}</option>)}
          </Select>
        </Field>
        <Field label="Department (optional)" htmlFor="admDept">
          <Select id="admDept" value={department} onChange={(e) => setDepartment(e.target.value)}>
            <option value="">None</option>
            {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </Select>
        </Field>
      </div>
      <Field label="Reason for admission" htmlFor="admReason"><Input id="admReason" value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Ward (optional)" htmlFor="admWard"><Input id="admWard" value={ward} onChange={(e) => setWard(e.target.value)} /></Field>
        <Field label="Bed (optional)" htmlFor="admBed"><Input id="admBed" value={bed} onChange={(e) => setBed(e.target.value)} /></Field>
      </div>
      <div className="flex justify-end">
        <Button type="submit" loading={save.isPending} disabled={!patient || !doctor || reason.trim().length < 3}>Admit patient</Button>
      </div>
    </form>
  );
}

// ---- Discharge summary -------------------------------------------------------------------------

type Row = { medicineName: string; dose: string; frequency: string; durationDays: string; route: string; timing: string; instructions: string };
const toRow = (m: Medication): Row => ({
  medicineName: m.medicineName, dose: m.dose, frequency: m.frequency, durationDays: m.durationDays ? String(m.durationDays) : '',
  route: m.route ?? '', timing: m.timing ?? '', instructions: m.instructions ?? '',
});
const blank = (): Row => ({ medicineName: '', dose: '', frequency: '', durationDays: '', route: '', timing: '', instructions: '' });

/** Draft editing (PUT, every field sent) or an amendment of a final summary (POST, with a reason). */
function SummaryForm({ admission, start, mode, onDone }: { admission: Admission; start: Summary | null; mode: 'draft' | 'amend'; onDone: () => void }) {
  const toast = useToast();
  const [f, setF] = useState({
    presentingComplaints: start?.presentingComplaints ?? '', finalDiagnosis: start?.finalDiagnosis ?? '', hospitalCourse: start?.hospitalCourse ?? '',
    procedures: start?.procedures ?? '', investigations: start?.investigations ?? '', conditionAtDischarge: start?.conditionAtDischarge ?? '',
    disposition: start?.disposition ?? '', advice: start?.advice ?? '', followUpDate: start?.followUpDate?.slice(0, 10) ?? '',
    followUpInstructions: start?.followUpInstructions ?? '',
  });
  const [rows, setRows] = useState<Row[]>(start?.medications?.length ? start.medications.map(toRow) : []);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((s) => ({ ...s, [k]: e.target.value }));
  const setRow = (i: number, k: keyof Row, v: string) => setRows((s) => s.map((r, n) => (n === i ? { ...r, [k]: v } : r)));
  const body = () => {
    const meds = rows.filter((r) => r.medicineName.trim()).map((r) => ({
      medicineName: r.medicineName.trim(), dose: r.dose.trim(), frequency: r.frequency.trim(),
      durationDays: r.durationDays ? Number(r.durationDays) : undefined, route: r.route || undefined, timing: r.timing || undefined,
      instructions: r.instructions.trim() || undefined,
    }));
    return {
      presentingComplaints: f.presentingComplaints, finalDiagnosis: f.finalDiagnosis, hospitalCourse: f.hospitalCourse, procedures: f.procedures,
      investigations: f.investigations, advice: f.advice, followUpInstructions: f.followUpInstructions,
      conditionAtDischarge: f.conditionAtDischarge || undefined, disposition: f.disposition || undefined,
      followUpDate: f.followUpDate || undefined, medications: meds,
    };
  };
  const save = useMutation({
    mutationFn: () =>
      mode === 'draft'
        ? apiRequest(`admissions/${admission.id}/discharge-summary`, { method: 'PUT', body: body() })
        : apiRequest(`discharge-summaries/${start!.id}/amend`, { method: 'POST', body: { ...body(), reason: reason.trim() } }),
    onSuccess: () => { toast.success(mode === 'draft' ? 'Draft saved' : 'Amendment saved'); onDone(); },
    onError: (e: Error) => setError(e.message),
  });
  const area = (k: keyof typeof f, title: string, rowsN = 3) => (
    <Field label={title} htmlFor={`ds-${k}`}><Textarea id={`ds-${k}`} rows={rowsN} value={f[k]} onChange={set(k)} /></Field>
  );
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        const bad = rows.find((r) => r.medicineName.trim() && (!r.dose.trim() || !r.frequency.trim()));
        if (bad) return setError(`${bad.medicineName}: dose and frequency are needed`);
        setError(null);
        save.mutate();
      }}
    >
      {area('presentingComplaints', 'Presenting complaints', 2)}
      {area('finalDiagnosis', 'Final diagnosis', 2)}
      {area('hospitalCourse', 'Course in hospital', 4)}
      {area('procedures', 'Procedures (optional)', 2)}
      {area('investigations', 'Key investigations (optional)', 3)}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="How the patient left" htmlFor="ds-disposition">
          <Select id="ds-disposition" value={f.disposition} onChange={set('disposition')}>
            <option value="">Select</option>
            {DISPOSITIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </Select>
        </Field>
        <Field label="Condition at discharge" htmlFor="ds-condition">
          <Select id="ds-condition" value={f.conditionAtDischarge} onChange={set('conditionAtDischarge')} disabled={f.disposition === 'DECEASED'}>
            <option value="">Select</option>
            {CONDITIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </Select>
        </Field>
      </div>
      <div className="space-y-2">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted">Medicines on discharge</p>
        {rows.map((r, i) => (
          <div key={i} className="grid grid-cols-2 gap-2 sm:grid-cols-[2fr_1fr_1fr_0.7fr_1.2fr_1.2fr_auto]">
            <Input aria-label={`Medicine ${i + 1}`} placeholder="Medicine" value={r.medicineName} onChange={(e) => setRow(i, 'medicineName', e.target.value)} />
            <Input aria-label={`Medicine ${i + 1} dose`} placeholder="Dose" value={r.dose} onChange={(e) => setRow(i, 'dose', e.target.value)} />
            <Input aria-label={`Medicine ${i + 1} frequency`} placeholder="Frequency" value={r.frequency} onChange={(e) => setRow(i, 'frequency', e.target.value)} />
            <Input aria-label={`Medicine ${i + 1} days`} placeholder="Days" inputMode="numeric" value={r.durationDays} onChange={(e) => setRow(i, 'durationDays', e.target.value.replace(/\D/g, ''))} />
            <Select aria-label={`Medicine ${i + 1} route`} value={r.route} onChange={(e) => setRow(i, 'route', e.target.value)}>
              {ROUTES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </Select>
            <Select aria-label={`Medicine ${i + 1} timing`} value={r.timing} onChange={(e) => setRow(i, 'timing', e.target.value)}>
              {TIMINGS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </Select>
            <Button type="button" variant="ghost" size="sm" aria-label={`Remove medicine ${i + 1}`} onClick={() => setRows((s) => s.filter((_, n) => n !== i))}>
              <Trash2 className="h-4 w-4" aria-hidden />
            </Button>
          </div>
        ))}
        <Button type="button" variant="ghost" size="sm" onClick={() => setRows((s) => [...s, blank()])} disabled={rows.length >= 50}>
          <Plus className="h-4 w-4" aria-hidden /> Add medicine
        </Button>
      </div>
      {area('advice', 'Advice (optional)', 2)}
      <div className="grid gap-3 sm:grid-cols-[12rem_1fr]">
        <Field label="Follow-up date (optional)" htmlFor="ds-followUpDate"><Input id="ds-followUpDate" type="date" value={f.followUpDate} onChange={set('followUpDate')} /></Field>
        <Field label="Follow-up instructions (optional)" htmlFor="ds-followUpInstructions"><Input id="ds-followUpInstructions" value={f.followUpInstructions} onChange={set('followUpInstructions')} /></Field>
      </div>
      {mode === 'amend' ? <Field label="Reason for the amendment" htmlFor="ds-reason"><Input id="ds-reason" value={reason} onChange={(e) => setReason(e.target.value)} /></Field> : null}
      {error ? <p role="alert" className="text-sm text-danger">{error}</p> : null}
      <Button type="submit" loading={save.isPending} disabled={mode === 'amend' && reason.trim().length < 5}>{mode === 'draft' ? 'Save draft' : 'Save amendment'}</Button>
    </form>
  );
}

function SummaryView({ s }: { s: Summary }) {
  const block = (title: string, text: string | null) =>
    text ? (<div><p className="text-xs font-semibold uppercase tracking-wide text-muted">{title}</p><p className="whitespace-pre-wrap text-sm">{text}</p></div>) : null;
  return (
    <div className="space-y-3">
      {block('Presenting complaints', s.presentingComplaints)}
      {block('Final diagnosis', s.finalDiagnosis)}
      {block('Course in hospital', s.hospitalCourse)}
      {block('Procedures', s.procedures)}
      {block('Key investigations', s.investigations)}
      {block('Condition at discharge', [label(DISPOSITIONS, s.disposition), label(CONDITIONS, s.conditionAtDischarge)].filter(Boolean).join('. ') || null)}
      {s.medications?.length ? (
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-muted">Medicines on discharge</p>
          <ul className="list-disc pl-5 text-sm">
            {s.medications.map((m, i) => (
              <li key={i}>
                <span className="font-medium">{m.medicineName}</span> {m.dose}, {m.frequency}
                {m.durationDays ? `, ${m.durationDays} days` : ''}
                {[label(ROUTES, m.route), label(TIMINGS, m.timing)].filter(Boolean).map((x) => `, ${x.toLowerCase()}`).join('')}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {block('Advice', s.advice)}
      {block('Follow-up', [s.followUpDate ? `Review on ${formatDate(s.followUpDate)}` : null, s.followUpInstructions].filter(Boolean).join('\n') || null)}
      {s.amendmentReason ? <p className="text-xs text-muted">Version {s.version}: {s.amendmentReason}</p> : null}
    </div>
  );
}

// ---- One admission -----------------------------------------------------------------------------

function Transfer({ a, onDone }: { a: Admission; onDone: () => void }) {
  const toast = useToast();
  const { doctors, departments } = useDoctorsAndDepartments(a.facilityId);
  const [doctor, setDoctor] = useState(a.attendingDoctor.id);
  const [department, setDepartment] = useState(a.department?.id ?? '');
  const [ward, setWard] = useState(a.ward ?? '');
  const [bed, setBed] = useState(a.bed ?? '');
  const save = useMutation({
    mutationFn: () =>
      apiRequest(`admissions/${a.id}`, {
        method: 'PATCH',
        body: {
          attendingDoctorId: doctor !== a.attendingDoctor.id ? doctor : undefined,
          departmentId: department && department !== a.department?.id ? department : undefined,
          ward: ward !== (a.ward ?? '') ? ward : undefined, bed: bed !== (a.bed ?? '') ? bed : undefined,
        },
      }),
    onSuccess: () => { toast.success('Admission updated'); onDone(); },
    onError: (e: Error) => toast.error(e.message),
  });
  const changed = doctor !== a.attendingDoctor.id || (department && department !== a.department?.id) || ward !== (a.ward ?? '') || bed !== (a.bed ?? '');
  return (
    <form className="grid gap-3 sm:grid-cols-[1.4fr_1.2fr_1fr_0.7fr_auto] sm:items-end" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
      <Field label="Attending doctor" htmlFor="trDoctor">
        <Select id="trDoctor" value={doctor} onChange={(e) => setDoctor(e.target.value)}>
          {doctors.some((d) => d.id === a.attendingDoctor.id) ? null : <option value={a.attendingDoctor.id}>{a.attendingDoctor.fullName}</option>}
          {doctors.map((d) => <option key={d.id} value={d.id}>{d.fullName}</option>)}
        </Select>
      </Field>
      <Field label="Department" htmlFor="trDept">
        <Select id="trDept" value={department} onChange={(e) => setDepartment(e.target.value)}>
          <option value="">{a.department ? a.department.name : 'None'}</option>
          {departments.filter((d) => d.id !== a.department?.id).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
        </Select>
      </Field>
      <Field label="Ward" htmlFor="trWard"><Input id="trWard" value={ward} onChange={(e) => setWard(e.target.value)} /></Field>
      <Field label="Bed" htmlFor="trBed"><Input id="trBed" value={bed} onChange={(e) => setBed(e.target.value)} /></Field>
      <Button type="submit" variant="secondary" loading={save.isPending} disabled={!changed}>Save</Button>
    </form>
  );
}

export function AdmissionPanel({ admissionId, perms, onChanged }: { admissionId: string; perms: Perms; onChanged: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [confirm, setConfirm] = useState<'discharge' | 'discard' | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [cancelling, setCancelling] = useState(false);
  const key = ['admission', admissionId];
  const q = useQuery({ queryKey: key, queryFn: () => apiRequest<Admission>(`admissions/${admissionId}`, { query: { includeHistory: true } }) });
  const refresh = () => { void qc.invalidateQueries({ queryKey: key }); onChanged(); };
  const act = useMutation({
    mutationFn: (what: 'discharge' | 'discard' | 'cancel') =>
      what === 'discharge' ? apiRequest(`admissions/${admissionId}/discharge`, { method: 'POST', body: {} })
        : what === 'discard' ? apiRequest(`admissions/${admissionId}/discharge-summary`, { method: 'DELETE' })
          : apiRequest(`admissions/${admissionId}/cancel`, { method: 'POST', body: { reason: cancelReason.trim() } }),
    onSuccess: (_, what) => {
      toast.success(what === 'discharge' ? 'Patient discharged' : what === 'discard' ? 'Draft discarded' : 'Admission cancelled');
      setConfirm(null); setCancelling(false); setEditing(false); refresh();
    },
    onError: (e: Error) => { setConfirm(null); toast.error(e.message); },
  });
  if (q.isError) return <ErrorState message={(q.error as Error).message} onRetry={() => void q.refetch()} />;
  if (!q.data) return <Skeleton className="h-48" />;
  const a = q.data;
  const current = a.status === 'ADMITTED';
  const attending = a.attendingDoctor.id === perms.meId;
  const s = a.summary ?? null;
  const canAmend = perms.canWrite && s?.status === 'FINAL' && (attending || s.authorId === perms.meId);

  return (
    <div className="space-y-5">
      <div className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
        <p><span className="text-muted">Patient: </span><span className="font-medium">{a.patient.fullName}</span> <code className="text-xs text-muted">{a.patient.uhid}</code></p>
        <p><span className="text-muted">Status: </span><StatusBadge status={a.status === 'ADMITTED' ? 'IN_PROCESS' : a.status === 'DISCHARGED' ? 'COMPLETED' : 'CANCELLED'} label={a.status.charAt(0) + a.status.slice(1).toLowerCase()} /></p>
        <p><span className="text-muted">Admitted: </span>{formatDateTime(a.admittedAt)}</p>
        {a.dischargedAt ? <p><span className="text-muted">Discharged: </span>{formatDateTime(a.dischargedAt)}</p> : null}
        <p><span className="text-muted">Attending: </span>{a.attendingDoctor.fullName}</p>
        <p><span className="text-muted">Where: </span>{[a.department?.name, a.ward ? `Ward ${a.ward}` : null, a.bed ? `Bed ${a.bed}` : null].filter(Boolean).join(', ') || '—'}</p>
        <p className="sm:col-span-2"><span className="text-muted">Reason: </span>{a.reason}</p>
        {a.cancelReason ? <p className="sm:col-span-2"><span className="text-muted">Cancelled: </span>{a.cancelReason}</p> : null}
      </div>

      {current && perms.canManage ? (
        <section className="space-y-2 border-t border-line pt-3">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">Transfer</h3>
          <Transfer a={a} onDone={refresh} />
          {cancelling ? (
            <form className="flex items-end gap-2" onSubmit={(e) => { e.preventDefault(); act.mutate('cancel'); }}>
              <div className="flex-1"><Field label="Why is this admission being cancelled?" htmlFor="cxReason"><Input id="cxReason" value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} /></Field></div>
              <Button type="submit" variant="danger" loading={act.isPending} disabled={cancelReason.trim().length < 5}>Cancel admission</Button>
            </form>
          ) : (
            <button type="button" className="text-xs font-medium text-danger" onClick={() => setCancelling(true)}>Admitted in error? Cancel this admission</button>
          )}
        </section>
      ) : null}

      {perms.canClinical ? (
        <section className="space-y-3 border-t border-line pt-3">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">Discharge summary</h3>
            {s ? <Badge tone={s.status === 'FINAL' ? 'success' : 'neutral'}>{s.status === 'FINAL' ? `Final${s.version > 1 ? `, version ${s.version}` : ''}` : 'Draft'}</Badge> : null}
            {s?.status === 'FINAL' ? (
              <a href={`/api/bff/discharge-summaries/${s.id}/pdf`} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-sm font-medium text-primary hover:underline">
                <FileText className="h-4 w-4" aria-hidden /> Print
              </a>
            ) : null}
          </div>
          {current && perms.canWrite && attending ? (
            <>
              <SummaryForm key={s?.id ?? 'new'} admission={a} start={s} mode="draft" onDone={refresh} />
              <div className="flex flex-wrap gap-2 border-t border-line pt-3">
                <Button onClick={() => setConfirm('discharge')} disabled={!s}>Discharge patient</Button>
                {s ? <Button variant="ghost" onClick={() => setConfirm('discard')}>Discard draft</Button> : null}
                {!s ? <p className="self-center text-sm text-muted">Save the draft first.</p> : null}
              </div>
            </>
          ) : current ? (
            <p className="text-sm text-muted">The attending doctor writes the summary; it is shown here once the patient is discharged.</p>
          ) : null}
          {!current && s?.status === 'FINAL' ? (
            editing ? <SummaryForm admission={a} start={s} mode="amend" onDone={() => { setEditing(false); refresh(); }} /> : (
              <>
                <SummaryView s={s} />
                {canAmend ? <Button variant="secondary" onClick={() => setEditing(true)}>Amend summary</Button> : null}
              </>
            )
          ) : null}
          {!current && !s && a.status === 'DISCHARGED' ? <p className="text-sm text-muted">No summary.</p> : null}
          {a.summaryHistory?.length ? (
            <div className="text-sm">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted">Earlier versions</p>
              <ul className="space-y-1">
                {a.summaryHistory.map((h) => (
                  <li key={h.id}>
                    <a href={`/api/bff/discharge-summaries/${h.id}/pdf`} target="_blank" rel="noopener noreferrer" className="text-muted line-through hover:underline">
                      Version {h.version}
                    </a>
                    {h.finalizedAt ? <span className="ml-2 text-xs text-muted">{formatDateTime(h.finalizedAt)}</span> : null}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </section>
      ) : null}

      <ConfirmDialog
        open={confirm === 'discharge'}
        title="Discharge this patient?"
        message="The saved draft becomes the final discharge summary and the stay ends. Later changes are made as amendments."
        confirmLabel="Discharge"
        loading={act.isPending}
        onConfirm={() => act.mutate('discharge')}
        onClose={() => setConfirm(null)}
      />
      <ConfirmDialog
        open={confirm === 'discard'}
        title="Discard the draft?"
        message="The draft summary will be deleted."
        confirmLabel="Discard"
        danger
        loading={act.isPending}
        onConfirm={() => act.mutate('discard')}
        onClose={() => setConfirm(null)}
      />
    </div>
  );
}

// ---- Page --------------------------------------------------------------------------------------

export function AdmissionsView({ facilities, canListFacilities, ...perms }: Perms & { facilities: FacilityOption[]; canListFacilities: boolean }) {
  const items = useFacilityOptions(facilities, canListFacilities);
  const [chosen, setChosen] = useState('');
  const facilityId = chosen || items[0]?.id || '';
  const [status, setStatus] = useState('ADMITTED');
  const [page, setPage] = useState(1);
  const [admitting, setAdmitting] = useState(false);
  const [open, setOpen] = useState<Admission | null>(null);
  const list = useList<Admission>('admissions', { facilityId, status, page, pageSize: 10 }, !!facilityId);

  const columns: Column<Admission>[] = [
    { key: 'patient', header: 'Patient', cell: (a) => (<div><p className="font-medium">{a.patient.fullName}</p><p className="text-xs text-muted">{a.patient.uhid}</p></div>) },
    { key: 'where', header: 'Ward / bed', cell: (a) => [a.ward, a.bed].filter(Boolean).join(' / ') || <span className="text-muted">—</span> },
    { key: 'dept', header: 'Department', cell: (a) => a.department?.name ?? <span className="text-muted">—</span> },
    { key: 'doctor', header: 'Attending', cell: (a) => a.attendingDoctor.fullName },
    { key: 'admitted', header: 'Admitted', cell: (a) => formatDateTime(a.admittedAt) },
    {
      key: 'summary', header: 'Summary',
      cell: (a) => (a.currentSummary ? <Badge tone={a.currentSummary.status === 'FINAL' ? 'success' : 'neutral'}>{a.currentSummary.status === 'FINAL' ? 'Final' : 'Draft'}</Badge> : <span className="text-muted">—</span>),
    },
    { key: 'open', header: '', cell: (a) => <Button size="sm" variant="secondary" onClick={() => setOpen(a)}>Open</Button> },
  ];

  return (
    <div>
      <PageHeader
        title="Admissions"
        description="Inpatients by facility. The attending doctor writes the discharge summary; discharging makes it final."
        actions={perms.canManage ? <Button disabled={!facilityId} onClick={() => setAdmitting(true)}><Plus className="h-4 w-4" aria-hidden /> Admit patient</Button> : undefined}
      />
      <Card>
        <div className="flex flex-wrap gap-3 border-b border-line p-4">
          <Select aria-label="Facility" value={facilityId} onChange={(e) => { setChosen(e.target.value); setPage(1); }} className="w-full sm:w-56">
            {items.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </Select>
          <Select aria-label="Status" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} className="w-44">
            <option value="ADMITTED">Admitted now</option>
            <option value="DISCHARGED">Discharged</option>
            <option value="CANCELLED">Cancelled</option>
          </Select>
        </div>
        {!facilityId ? <EmptyState title="No facility available" /> : (
          <DataTable
            columns={columns}
            rows={list.data?.items}
            rowKey={(a) => a.id}
            loading={list.isLoading || list.isFetching}
            error={list.isError ? (list.error as Error).message : null}
            onRetry={() => void list.refetch()}
            emptyTitle={status === 'ADMITTED' ? 'No patients admitted' : 'Nothing here'}
            page={page}
            pageSize={10}
            total={list.data?.total ?? 0}
            onPageChange={setPage}
          />
        )}
      </Card>
      <Modal open={admitting} onClose={() => setAdmitting(false)} title="Admit patient">
        {admitting ? <AdmitForm facilityId={facilityId} onDone={() => { setAdmitting(false); void list.refetch(); }} /> : null}
      </Modal>
      <Modal open={!!open} onClose={() => setOpen(null)} title={open ? `Admission · ${open.patient.fullName}` : ''} wide>
        {open ? <AdmissionPanel admissionId={open.id} perms={perms} onChanged={() => void list.refetch()} /> : null}
      </Modal>
    </div>
  );
}
