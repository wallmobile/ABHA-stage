'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Badge, type Tone } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { Field, Input, Select } from '@/components/ui/form';
import { EmptyState, ErrorState, Skeleton } from '@/components/ui/states';
import { useToast } from '@/components/ui/toast';
import { apiRequest, type ApiError } from '@/lib/client-api';
import { formatDateTime } from '@/lib/format';
import { useFacilityOptions, type FacilityOption } from '@/lib/hooks';

interface Options { purposes: { code: string; text: string }[]; hiTypes: string[]; accessModes: string[] }
interface DataRequest { id: string; status: string; pagesReceived: number; pageCount: number | null; reason: string | null; createdAt: string; completedAt: string | null }
interface Artefact {
  id: string; artefactId: string; status: string; hipId: string | null; hipName: string | null; hiTypes: string[]; rangeFrom: string | null; rangeTo: string | null;
  expiresAt: string | null; signature: 'UNVERIFIED' | null; dataRequests: DataRequest[];
}
interface ConsentRequest {
  id: string; status: string; purposeCode: string; hiTypes: string[]; rangeFrom: string; rangeTo: string; dataEraseAt: string; error: string | null;
  createdAt: string; patientId: string; artefacts: Artefact[];
}
interface RecordRow { id: string; careContextReference: string; hiType: string | null; checksumOk: boolean; receivedAt: string; pageNumber: number }
interface TransferView { id: string; status: string; reason: string | null; pagesReceived: number; pageCount: number | null; records: RecordRow[] }
interface PatientHit { id: string; fullName: string; uhid?: string; phone?: string }

const REQUEST_STATUS: Record<string, [string, Tone]> = {
  SENT: ['Sent to ABDM', 'info'], REQUESTED: ['Waiting for the patient', 'warning'], GRANTED: ['Patient agreed', 'success'], DENIED: ['Patient said no', 'danger'],
  EXPIRED: ['Expired', 'neutral'], REVOKED: ['Patient withdrew consent', 'danger'], FAILED: ['Not accepted', 'danger'],
};
const ARTEFACT_STATUS: Record<string, [string, Tone]> = {
  NOTIFIED: ['Fetching details', 'info'], GRANTED: ['Active', 'success'], REVOKED: ['Withdrawn', 'danger'], EXPIRED: ['Expired', 'neutral'], DENIED: ['Denied', 'danger'],
};
const TRANSFER_STATUS: Record<string, [string, Tone]> = {
  SENT: ['Asked, waiting for ABDM', 'info'], ACKNOWLEDGED: ['Waiting for the records', 'warning'], RECEIVING: ['Receiving', 'info'], RECEIVED: ['Received', 'success'], FAILED: ['Failed', 'danger'],
};
const HI_LABEL: Record<string, string> = {
  OPConsultation: 'Consultation', Prescription: 'Prescription', DiagnosticReport: 'Diagnostic report', DischargeSummary: 'Discharge summary',
  ImmunizationRecord: 'Immunization', HealthDocumentRecord: 'Health document', WellnessRecord: 'Wellness', Invoice: 'Invoice',
};
const day = (d: Date) => d.toISOString().slice(0, 10);
const startOfDay = (v: string) => new Date(`${v}T00:00:00.000Z`).toISOString();
const endOfDay = (v: string) => new Date(`${v}T23:59:59.000Z`).toISOString();

function Status({ map, value }: { map: Record<string, [string, Tone]>; value: string }) {
  const [label, tone] = map[value] ?? [value, 'neutral' as Tone];
  return <Badge tone={tone}>{label}</Badge>;
}

export function HiuDesk({ facilities, canRequest, canListFacilities }: { facilities: FacilityOption[]; canRequest: boolean; canListFacilities: boolean }) {
  const options = useFacilityOptions(facilities, canListFacilities);
  const [facilityId, setFacilityId] = useState('');
  const facility = facilityId || options[0]?.id || '';
  const list = useQuery({
    queryKey: ['hiu-requests', facility],
    queryFn: () => apiRequest<{ items: ConsentRequest[] }>('abdm/hiu/consent-requests', { query: { facilityId: facility } }),
    enabled: !!facility,
    // The patient answers on their own time and ABDM's answer comes on a callback: look again while anything is open.
    refetchInterval: (q) => (q.state.data?.items.some((r) => ['SENT', 'REQUESTED'].includes(r.status) || r.artefacts.some((a) => a.dataRequests.some((d) => ['SENT', 'ACKNOWLEDGED', 'RECEIVING'].includes(d.status)))) ? 5000 : false),
  });

  return (
    <div className="space-y-4">
      {options.length > 1 ? (
        <Card className="p-4">
          <Field label="Facility" htmlFor="hiu-facility">
            <Select id="hiu-facility" value={facility} onChange={(e) => setFacilityId(e.target.value)}>
              {options.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
            </Select>
          </Field>
        </Card>
      ) : null}
      {canRequest && facility ? <NewRequest facilityId={facility} /> : null}
      <Card>
        <CardHeader title="Requests" />
        {list.isError ? <ErrorState message={(list.error as Error).message} onRetry={() => void list.refetch()} /> : !list.data ? <Skeleton className="m-5 h-24" /> : list.data.items.length === 0 ? (
          <EmptyState title="No requests yet" description="Ask for a patient's records above." />
        ) : (
          <ul className="divide-y divide-line">{list.data.items.map((r) => <RequestRow key={r.id} r={r} canRequest={canRequest} />)}</ul>
        )}
      </Card>
    </div>
  );
}

function NewRequest({ facilityId }: { facilityId: string }) {
  const qc = useQueryClient();
  const toast = useToast();
  const opts = useQuery({ queryKey: ['hiu-options'], queryFn: () => apiRequest<Options>('abdm/hiu/options') });
  const [q, setQ] = useState('');
  const [patient, setPatient] = useState<PatientHit | null>(null);
  const [purpose, setPurpose] = useState('CAREMGT');
  const [types, setTypes] = useState<string[]>(['OPConsultation', 'Prescription']);
  const today = new Date();
  const [from, setFrom] = useState(day(new Date(today.getTime() - 365 * 86_400_000)));
  const [to, setTo] = useState(day(today));
  const [until, setUntil] = useState(day(new Date(today.getTime() + 30 * 86_400_000)));

  const hits = useQuery({
    queryKey: ['hiu-patients', q],
    queryFn: () => apiRequest<{ items: PatientHit[] }>('patients', { query: { q, pageSize: 5 } }),
    enabled: q.trim().length >= 3 && !patient,
  });
  const send = useMutation({
    mutationFn: () => apiRequest<ConsentRequest>('abdm/hiu/consent-requests', {
      method: 'POST',
      body: { facilityId, patientId: patient!.id, purposeCode: purpose, hiTypes: types, accessMode: 'VIEW', rangeFrom: startOfDay(from), rangeTo: endOfDay(to), dataEraseAt: endOfDay(until) },
    }),
    onSuccess: () => { toast.success('Request sent. The patient is asked in their ABHA app.'); setPatient(null); setQ(''); void qc.invalidateQueries({ queryKey: ['hiu-requests'] }); },
    onError: (e: ApiError) => toast.error(e.message),
  });
  const toggle = (t: string) => setTypes((cur) => (cur.includes(t) ? cur.filter((x) => x !== t) : [...cur, t]));

  return (
    <Card>
      <CardHeader title="Ask for a patient's records" />
      <div className="space-y-4 p-5">
        <Field label="Patient" htmlFor="hiu-patient" hint="The patient must have an ABHA address on file.">
          {patient ? (
            <div className="flex items-center justify-between rounded-lg border border-line px-3 py-2 text-sm">
              <span>{patient.fullName}{patient.uhid ? ` (${patient.uhid})` : ''}</span>
              <Button variant="ghost" size="sm" onClick={() => setPatient(null)}>Change</Button>
            </div>
          ) : (
            <>
              <Input id="hiu-patient" placeholder="Name, UHID or phone (3 or more characters)" value={q} onChange={(e) => setQ(e.target.value)} />
              {hits.data?.items.length ? (
                <ul className="mt-1 divide-y divide-line rounded-lg border border-line">
                  {hits.data.items.map((p) => (
                    <li key={p.id}><button type="button" className="w-full px-3 py-2 text-left text-sm hover:bg-canvas" onClick={() => setPatient(p)}>{p.fullName}{p.uhid ? ` (${p.uhid})` : ''}</button></li>
                  ))}
                </ul>
              ) : null}
            </>
          )}
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Purpose" htmlFor="hiu-purpose">
            <Select id="hiu-purpose" value={purpose} onChange={(e) => setPurpose(e.target.value)}>
              {(opts.data?.purposes ?? [{ code: 'CAREMGT', text: 'Care Management' }]).map((p) => <option key={p.code} value={p.code}>{p.text}</option>)}
            </Select>
          </Field>
          <fieldset>
            <legend className="mb-1 block text-xs font-medium text-muted">Kinds of record</legend>
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              {(opts.data?.hiTypes ?? []).map((t) => (
                <label key={t} className="flex items-center gap-1.5 text-sm"><input type="checkbox" checked={types.includes(t)} onChange={() => toggle(t)} />{HI_LABEL[t] ?? t}</label>
              ))}
            </div>
          </fieldset>
          <Field label="Records from" htmlFor="hiu-from"><Input id="hiu-from" type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} /></Field>
          <Field label="Records up to" htmlFor="hiu-to"><Input id="hiu-to" type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} /></Field>
          <Field label="Access ends on" htmlFor="hiu-until" hint="After this date the records can no longer be requested."><Input id="hiu-until" type="date" value={until} min={day(today)} onChange={(e) => setUntil(e.target.value)} /></Field>
        </div>
        <Button loading={send.isPending} disabled={!patient || types.length === 0} onClick={() => send.mutate()}>Send request</Button>
      </div>
    </Card>
  );
}

function RequestRow({ r, canRequest }: { r: ConsentRequest; canRequest: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const refresh = useMutation({
    mutationFn: () => apiRequest(`abdm/hiu/consent-requests/${r.id}/refresh`, { method: 'POST' }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['hiu-requests'] }),
    onError: (e: ApiError) => toast.error(e.message),
  });
  return (
    <li className="space-y-3 p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm">
          <div className="font-medium">{r.hiTypes.map((t) => HI_LABEL[t] ?? t).join(', ')}</div>
          <div className="text-xs text-muted">{formatDateTime(r.createdAt)} · {r.rangeFrom.slice(0, 10)} to {r.rangeTo.slice(0, 10)}</div>
        </div>
        <div className="flex items-center gap-2">
          <Status map={REQUEST_STATUS} value={r.status} />
          {r.status === 'REQUESTED' ? <Button variant="secondary" size="sm" loading={refresh.isPending} onClick={() => refresh.mutate()}>Check now</Button> : null}
        </div>
      </div>
      {r.error ? <p className="text-xs text-danger">{r.error}</p> : null}
      {r.artefacts.map((a) => <ArtefactBlock key={a.id} a={a} canRequest={canRequest} />)}
    </li>
  );
}

function ArtefactBlock({ a, canRequest }: { a: Artefact; canRequest: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const get = useMutation({
    mutationFn: () => apiRequest<TransferView>(`abdm/hiu/artefacts/${a.id}/request-data`, { method: 'POST', body: {} }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['hiu-requests'] }),
    onError: (e: ApiError) => toast.error(e.message),
  });
  const latest = a.dataRequests[0];
  return (
    <div className="rounded-lg border border-line p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <span className="font-medium">{a.hipName ?? a.hipId ?? 'Provider'}</span>
          {a.expiresAt ? <span className="ml-2 text-xs text-muted">access until {a.expiresAt.slice(0, 10)}</span> : null}
        </div>
        <div className="flex items-center gap-2">
          <Status map={ARTEFACT_STATUS} value={a.status} />
          {canRequest && a.status === 'GRANTED' ? <Button size="sm" loading={get.isPending} onClick={() => get.mutate()}>{latest ? 'Request again' : 'Get records'}</Button> : null}
        </div>
      </div>
      {/* NHA publishes no way to verify the consent signature, so it is never shown as verified. */}
      {a.signature ? <p className="mt-1 text-xs text-muted">Consent signature: not verified (no verification method is published by NHA).</p> : null}
      {latest ? <Transfer id={latest.id} initial={latest} /> : null}
    </div>
  );
}

function Transfer({ id, initial }: { id: string; initial: DataRequest }) {
  const q = useQuery({
    queryKey: ['hiu-transfer', id],
    queryFn: () => apiRequest<TransferView>(`abdm/hiu/data-requests/${id}`),
    refetchInterval: (query) => (['SENT', 'ACKNOWLEDGED', 'RECEIVING'].includes(query.state.data?.status ?? initial.status) ? 4000 : false),
  });
  const [open, setOpen] = useState<string | null>(null);
  const status = q.data?.status ?? initial.status;
  return (
    <div className="mt-2 space-y-2">
      <div className="flex items-center gap-2"><Status map={TRANSFER_STATUS} value={status} />{q.data?.pageCount ? <span className="text-xs text-muted">{q.data.pagesReceived} of {q.data.pageCount} received</span> : null}</div>
      {q.data?.reason ? <p className="text-xs text-danger">{q.data.reason}</p> : null}
      {q.data?.records.length ? (
        <ul className="divide-y divide-line rounded-lg border border-line">
          {q.data.records.map((rec) => (
            <li key={rec.id} className="px-3 py-2">
              <div className="flex items-center justify-between">
                <span>{HI_LABEL[rec.hiType ?? ''] ?? rec.hiType ?? 'Record'} <span className="text-xs text-muted">· {rec.careContextReference}</span></span>
                <Button variant="ghost" size="sm" onClick={() => setOpen(open === rec.id ? null : rec.id)}>{open === rec.id ? 'Hide' : 'View'}</Button>
              </div>
              {open === rec.id ? <RecordView dataRequestId={id} recordId={rec.id} /> : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function RecordView({ dataRequestId, recordId }: { dataRequestId: string; recordId: string }) {
  const q = useQuery({
    queryKey: ['hiu-record', recordId],
    queryFn: () => apiRequest<{ content: unknown }>(`abdm/hiu/data-requests/${dataRequestId}/records/${recordId}`),
    // A record is clinical content and every read is audited: do not re-read it behind the user's back.
    staleTime: Infinity, refetchOnWindowFocus: false,
  });
  if (q.isError) return <p className="mt-2 text-xs text-danger">{(q.error as Error).message}</p>;
  if (!q.data) return <Skeleton className="mt-2 h-16" />;
  return <pre className="mt-2 max-h-80 overflow-auto rounded-lg bg-canvas p-3 text-xs">{JSON.stringify(q.data.content, null, 2)}</pre>;
}
