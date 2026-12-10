'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import QRCode from 'qrcode';
import { useEffect, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardHeader, PageHeader } from '@/components/ui/card';
import { DataTable, type Column } from '@/components/ui/data-table';
import { Field, Input, Select } from '@/components/ui/form';
import { ConfirmDialog, Modal } from '@/components/ui/modal';
import { EmptyState, ErrorState, Skeleton } from '@/components/ui/states';
import { useToast } from '@/components/ui/toast';
import { apiRequest, type Paged } from '@/lib/client-api';
import type { PatientRef } from './types';

interface Counter { id: string; code: string; name: string; isActive: boolean; qrUrl: string | null }
interface Facility { id: string; name: string; hipId: string | null; linkActive: boolean; counters: Counter[] }
interface Config { mode: string; simulated: boolean; disabledReason: string | null; qrUnavailableReason?: string | null; facilities: Facility[] }

interface ShareRow {
  id: string;
  counterCode: string;
  tokenNumber: number;
  status: 'REGISTERED' | 'NEEDS_REVIEW';
  newPatient: boolean;
  expired: boolean;
  createdAt: string;
  closedAt: string | null;
  reviewedAt: string | null;
  ackStatus: 'PENDING' | 'SENT' | 'FAILED';
  ackError: string | null;
  simulated: boolean;
  profile: {
    abhaNumber: string | null; abhaAddress: string; fullName: string; gender: string; dateOfBirth: string | null;
    yearOfBirth: number | null; phone: string | null; address: string | null;
  };
  patient: PatientRef | null;
}
interface ShareDetail extends ShareRow {
  candidates: PatientRef[];
  history: { at: string; event: string }[];
}

function Qr({ url, label }: { url: string; label: string }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void QRCode.toDataURL(url, { width: 220, margin: 2 }).then((d) => live && setSrc(d));
    return () => {
      live = false;
    };
  }, [url]);
  // eslint-disable-next-line @next/next/no-img-element -- a generated data URL, nothing to optimise
  return src ? <img src={src} alt={`QR code for ${label}`} width={220} height={220} /> : <Skeleton className="h-[220px] w-[220px]" />;
}

function Detail({ id, onClose }: { id: string; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [confirm, setConfirm] = useState<{ path: string; body?: object; title: string; message: string } | null>(null);
  const q = useQuery({ queryKey: ['share', id], queryFn: () => apiRequest<ShareDetail>(`abdm/scan-share/requests/${id}`) });
  const act = useMutation({
    mutationFn: (a: { path: string; body?: object }) =>
      apiRequest(`abdm/scan-share/requests/${id}/${a.path}`, { method: 'POST', body: a.body ?? {} }),
    onSuccess: () => {
      toast.success('Updated');
      setConfirm(null);
      void qc.invalidateQueries({ queryKey: ['share'] });
      void qc.invalidateQueries({ queryKey: ['shares'] });
    },
    onError: (e: Error) => {
      setConfirm(null);
      toast.error(e.message);
    },
  });

  if (q.isError) return <ErrorState message={(q.error as Error).message} onRetry={() => void q.refetch()} />;
  if (!q.data) return <Skeleton className="h-40" />;
  const r = q.data;
  const p = r.profile;
  return (
    <div className="space-y-4 text-sm">
      <p className="text-muted">Shared by the patient through ABDM. Check their identity before relying on it.</p>
      <dl className="grid gap-2 sm:grid-cols-2">
        {([
          ['Name', p.fullName], ['Gender', p.gender], ['Date of birth', p.dateOfBirth ?? (p.yearOfBirth ? `${p.yearOfBirth} (year only)` : null)],
          ['Mobile', p.phone], ['ABHA number', p.abhaNumber], ['ABHA address', p.abhaAddress], ['Address', p.address],
          ['Patient record', r.patient ? `${r.patient.fullName} (${r.patient.uhid})` : null],
        ] as [string, string | null][]).map(([k, v]) => (
          <div key={k}><dt className="text-xs text-muted">{k}</dt><dd className="break-words font-medium">{v ?? 'None'}</dd></div>
        ))}
      </dl>
      {r.status === 'NEEDS_REVIEW' && !r.expired ? (
        <div className="space-y-2 rounded-lg border border-warning bg-warning-soft p-3">
          <p className="font-medium">Choose the patient record</p>
          {r.candidates.map((c) => (
            <div key={c.id} className="flex items-center justify-between gap-2">
              <span>{c.fullName} ({c.uhid})</span>
              <Button size="sm" onClick={() => setConfirm({ path: 'resolve', body: { patientId: c.id }, title: 'Use this record?', message: `Attach this ABHA to ${c.fullName} (${c.uhid}).` })}>
                Same patient
              </Button>
            </div>
          ))}
          <Button size="sm" variant="secondary" onClick={() => setConfirm({ path: 'resolve', title: 'Register a new patient?', message: 'A new hospital patient ID will be created.' })}>
            Register as new patient
          </Button>
        </div>
      ) : null}
      {r.status === 'NEEDS_REVIEW' && r.expired ? <p role="alert" className="text-danger">Expired. Ask the patient to scan again.</p> : null}
      {r.ackStatus === 'FAILED' ? <p role="alert" className="text-danger">The token did not reach the patient&apos;s app: {r.ackError}</p> : null}
      <div className="flex flex-wrap gap-2">
        {r.status === 'REGISTERED' && !r.reviewedAt ? <Button size="sm" loading={act.isPending} onClick={() => act.mutate({ path: 'review' })}>Mark details reviewed</Button> : null}
        {r.ackStatus === 'FAILED' && !r.expired ? <Button size="sm" variant="secondary" loading={act.isPending} onClick={() => act.mutate({ path: 'retry-ack' })}>Send token again</Button> : null}
        {!r.closedAt ? <Button size="sm" variant="secondary" onClick={() => setConfirm({ path: 'close', title: 'Close queue entry?', message: `Token ${r.tokenNumber} at ${r.counterCode} will be closed.` })}>Close queue entry</Button> : null}
        <Button size="sm" variant="ghost" onClick={onClose}>Done</Button>
      </div>
      <ul className="border-t border-line pt-2 text-xs text-muted">
        {r.history.map((h, i) => (
          <li key={i}>{new Date(h.at).toLocaleString('en-IN')} · {h.event.replace(/-/g, ' ')}</li>
        ))}
      </ul>
      <ConfirmDialog
        open={!!confirm} title={confirm?.title ?? ''} message={confirm?.message ?? ''} confirmLabel="Confirm" loading={act.isPending}
        onClose={() => setConfirm(null)} onConfirm={() => confirm && act.mutate(confirm)}
      />
    </div>
  );
}

function Counters({ config, facility, canManage }: { config: Config; facility: Facility; canManage: boolean }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const refresh = () => void qc.invalidateQueries({ queryKey: ['scan-config'] });
  const add = useMutation({
    mutationFn: () => apiRequest('abdm/counters', { method: 'POST', body: { facilityId: facility.id, code, name } }),
    onSuccess: () => {
      setCode('');
      setName('');
      refresh();
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const toggle = useMutation({
    mutationFn: (c: Counter) => apiRequest(`abdm/counters/${c.id}`, { method: 'PUT', body: { isActive: !c.isActive } }),
    onSuccess: refresh,
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <Card className="mb-4">
      <CardHeader title="Counter QR codes" action={<span className="text-xs text-muted">Facility ID: {facility.hipId ?? 'not mapped'}</span>} />
      <div className="space-y-4 p-5">
        {!facility.hipId || !facility.linkActive ? (
          <p role="alert" className="rounded-lg bg-warning-soft p-3 text-sm">
            This facility has no active Health Facility Registry ID. The platform administrator must map it before a QR code can be shown.
          </p>
        ) : null}
        {config.simulated ? <p className="text-sm text-danger">Simulation mode: do not display these codes to patients.</p> : null}
        {config.qrUnavailableReason ? <p role="alert" className="rounded-lg bg-warning-soft p-3 text-sm">{config.qrUnavailableReason}. Ask the platform administrator.</p> : null}
        {facility.counters.length === 0 ? <EmptyState title="No counters yet" description="Add a registration counter such as OPD1." /> : null}
        <ul className="flex flex-wrap gap-4">
          {facility.counters.map((c) => (
            <li key={c.id} className="flex flex-col items-center gap-2 rounded-lg border border-line p-3 text-center">
              <p className="font-medium">{c.name} ({c.code})</p>
              {c.qrUrl ? <Qr url={c.qrUrl} label={c.name} /> : <p className="w-52 text-sm text-muted">{c.isActive ? 'QR not available' : 'Counter disabled'}</p>}
              <p className="text-xs text-muted">Scan with your ABHA app</p>
              {canManage ? <Button size="sm" variant="ghost" onClick={() => toggle.mutate(c)}>{c.isActive ? 'Disable' : 'Enable'}</Button> : null}
            </li>
          ))}
        </ul>
        {canManage ? (
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              add.mutate();
            }}
          >
            <Field label="Counter code" htmlFor="counterCode"><Input id="counterCode" maxLength={20} value={code} onChange={(e) => setCode(e.target.value.replace(/[^A-Za-z0-9]/g, ''))} /></Field>
            <Field label="Counter name" htmlFor="counterName"><Input id="counterName" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} /></Field>
            <Button type="submit" loading={add.isPending} disabled={!code || name.trim().length < 2}>Add counter</Button>
          </form>
        ) : null}
      </div>
    </Card>
  );
}

function Incoming({ facilityId }: { facilityId: string }) {
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<string | null>(null);
  const q = useQuery({
    queryKey: ['shares', facilityId, page],
    queryFn: () => apiRequest<Paged<ShareRow> & { failedCallbacks: number }>('abdm/scan-share/requests', { query: { facilityId, page, pageSize: 10 } }),
    refetchInterval: 10_000,
  });
  const columns: Column<ShareRow>[] = [
    { key: 'token', header: 'Token', cell: (r) => <strong>{r.counterCode}-{r.tokenNumber}</strong> },
    { key: 'name', header: 'Name', cell: (r) => r.profile.fullName },
    { key: 'patient', header: 'UHID', cell: (r) => r.patient?.uhid ?? '—' },
    {
      key: 'status', header: 'Status',
      cell: (r) => (
        <span className="flex flex-wrap justify-end gap-1 md:justify-start">
          {r.closedAt ? <Badge>Closed</Badge> : null}
          {r.status === 'NEEDS_REVIEW' ? <Badge tone="warning">{r.expired ? 'Expired' : 'Needs choice'}</Badge> : <Badge tone="success">{r.newPatient ? 'New patient' : 'Returning'}</Badge>}
          {r.ackStatus === 'FAILED' ? <Badge tone="danger">Token not sent</Badge> : null}
          {r.simulated ? <Badge tone="warning">Simulated</Badge> : null}
        </span>
      ),
    },
    { key: 'time', header: 'Received', cell: (r) => new Date(r.createdAt).toLocaleTimeString('en-IN') },
    { key: 'open', header: '', cell: (r) => <Button size="sm" variant="secondary" onClick={() => setSelected(r.id)}>Review</Button> },
  ];
  return (
    <Card>
      <CardHeader title="Incoming registrations" />
      {q.data?.failedCallbacks ? (
        <p role="alert" className="px-5 pt-2 text-sm text-danger">
          {q.data.failedCallbacks} share request(s) could not be processed. Ask affected patients to scan again.
        </p>
      ) : null}
      <DataTable
        columns={columns} rows={q.data?.items} rowKey={(r) => r.id} loading={q.isLoading} error={q.isError ? (q.error as Error).message : null}
        onRetry={() => void q.refetch()} emptyTitle="No registrations yet" emptyDescription="Patients who scan a counter QR code appear here."
        page={page} pageSize={10} total={q.data?.total ?? 0} onPageChange={setPage}
      />
      <Modal open={!!selected} onClose={() => setSelected(null)} title="Shared profile">
        {selected ? <Detail id={selected} onClose={() => setSelected(null)} /> : null}
      </Modal>
    </Card>
  );
}

export function ScanShareView({ canManageRequests, canManageCounters }: { canManageRequests: boolean; canManageCounters: boolean }) {
  const [chosen, setChosen] = useState('');
  const q = useQuery({ queryKey: ['scan-config'], queryFn: () => apiRequest<Config>('abdm/scan-share/config') });
  const facility = q.data?.facilities.find((f) => f.id === chosen) ?? q.data?.facilities[0];
  return (
    <div>
      <PageHeader
        title="Scan and Share" description="ABDM Scan and Register at the registration counter."
        actions={
          (q.data?.facilities.length ?? 0) > 1 ? (
            <Select aria-label="Facility" value={facility?.id} onChange={(e) => setChosen(e.target.value)}>
              {q.data!.facilities.map((f) => (
                <option key={f.id} value={f.id}>{f.name}</option>
              ))}
            </Select>
          ) : undefined
        }
      />
      {q.isError ? <Card><ErrorState message={(q.error as Error).message} onRetry={() => void q.refetch()} /></Card> : null}
      {q.isLoading ? <Skeleton className="h-64" /> : null}
      {q.data?.disabledReason ? <p role="alert" className="mb-4 rounded-lg bg-danger-soft p-3 text-sm">ABDM is not available: {q.data.disabledReason}</p> : null}
      {q.data && !facility ? <Card><EmptyState title="No facility available" /></Card> : null}
      {q.data && facility ? (
        <>
          <Counters key={facility.id} config={q.data} facility={facility} canManage={canManageCounters} />
          {canManageRequests && !q.data.disabledReason ? <Incoming key={`in-${facility.id}`} facilityId={facility.id} /> : null}
        </>
      ) : null}
    </div>
  );
}
