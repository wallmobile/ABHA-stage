'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FileText, Image as ImageIcon, Paperclip, Plus, Trash2 } from 'lucide-react';
import { useRef, useState } from 'react';
import { Badge, StatusBadge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { Modal } from '@/components/ui/modal';
import { ErrorState, Skeleton } from '@/components/ui/states';
import { useToast } from '@/components/ui/toast';
import { apiRequest, apiUpload } from '@/lib/client-api';
import { formatDateTime } from '@/lib/format';

export interface Attachment {
  id: string; kind: 'REPORT' | 'IMAGE' | 'DOCUMENT'; title: string; fileName: string; contentType: string; sizeBytes: number;
  createdAt: string; uploadedById: string;
}
export interface ResultComponent { id: string; name: string; code: string | null; value: string; unit: string | null; referenceRange: string | null; flag: string | null }
export interface LabResult {
  id: string; value: string; unit: string | null; referenceRange: string | null; flag: string | null; conclusion: string | null;
  enteredById: string; approvedAt: string | null; amendmentReason: string | null; components: ResultComponent[];
}
export interface LabOrderDetail {
  id: string; testName: string; testCode: string | null; category: 'LABORATORY' | 'IMAGING' | 'OTHER'; priority: string; status: string;
  createdAt: string; results: LabResult[]; attachments: Attachment[]; encounter?: { patient: { uhid: string; fullName: string } };
}

export const CATEGORY_LABELS = { LABORATORY: 'Laboratory', IMAGING: 'Imaging', OTHER: 'Other' } as const;
const FLAGS = ['', 'NORMAL', 'LOW', 'HIGH', 'CRITICAL'];
const flagTone = (f: string | null) => (f === 'CRITICAL' ? 'danger' : f === 'HIGH' || f === 'LOW' ? 'warning' : 'neutral');
const size = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

/** Files open in a new tab through the proxy; the API serves them with a sandboxing policy. */
export function AttachmentList({ items, canRemove, onRemoved }: { items: Attachment[]; canRemove?: (a: Attachment) => boolean; onRemoved?: () => void }) {
  const [target, setTarget] = useState<Attachment | null>(null);
  const [reason, setReason] = useState('');
  const toast = useToast();
  const remove = useMutation({
    mutationFn: () => apiRequest(`attachments/${target!.id}/remove`, { method: 'POST', body: { reason } }),
    onSuccess: () => {
      toast.success('File removed');
      setTarget(null);
      setReason('');
      onRemoved?.();
    },
    onError: (e: Error) => toast.error(e.message),
  });
  if (!items.length) return <p className="text-sm text-muted">No files</p>;
  return (
    <>
      <ul className="space-y-1">
        {items.map((a) => (
          <li key={a.id} className="flex items-center justify-between gap-2 text-sm">
            <a href={`/api/bff/attachments/${a.id}`} target="_blank" rel="noopener noreferrer" className="inline-flex min-w-0 items-center gap-2 font-medium text-primary hover:underline">
              {a.contentType === 'application/pdf' ? <FileText className="h-4 w-4 shrink-0" aria-hidden /> : <ImageIcon className="h-4 w-4 shrink-0" aria-hidden />}
              <span className="truncate">{a.title}</span>
            </a>
            <span className="flex shrink-0 items-center gap-2 text-xs text-muted">
              {size(a.sizeBytes)} · {formatDateTime(a.createdAt)}
              {canRemove?.(a) ? (
                <button type="button" aria-label={`Remove ${a.title}`} onClick={() => setTarget(a)} className="rounded p-1 hover:bg-canvas">
                  <Trash2 className="h-4 w-4" aria-hidden />
                </button>
              ) : null}
            </span>
          </li>
        ))}
      </ul>
      <Modal open={!!target} onClose={() => setTarget(null)} title="Remove file">
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); remove.mutate(); }}>
          <p className="text-sm text-muted">The file is hidden, not destroyed; the reason is recorded.</p>
          <Field label="Reason" htmlFor="rmReason"><Input id="rmReason" value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
          <Button type="submit" variant="danger" loading={remove.isPending} disabled={reason.trim().length < 5}>Remove file</Button>
        </form>
      </Modal>
    </>
  );
}

/** One file at a time: PDF, PNG or JPEG, up to 10 MB (checked again by the server from the file's bytes). */
export function UploadForm({ path, onDone, label = 'Add file' }: { path: string; onDone: () => void; label?: string }) {
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState('');
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const toast = useToast();
  const send = useMutation({
    mutationFn: () => {
      const form = new FormData();
      form.append('file', file!);
      if (title.trim()) form.append('title', title.trim());
      return apiUpload(path, form);
    },
    onSuccess: () => {
      toast.success('File added');
      setFile(null);
      setTitle('');
      if (input.current) input.current.value = '';
      onDone();
    },
    onError: (e: Error) => setError(e.message),
  });
  return (
    <form
      className="grid gap-2 sm:grid-cols-[1fr_1fr_auto] sm:items-end"
      onSubmit={(e) => {
        e.preventDefault();
        if (!file) return setError('Choose a file');
        if (file.size > 10 * 1024 * 1024) return setError('The file is larger than 10 MB');
        setError(null);
        send.mutate();
      }}
    >
      <Field label="File (PDF, PNG or JPEG, up to 10 MB)" htmlFor={`f-${path}`}>
        <input
          ref={input}
          id={`f-${path}`}
          type="file"
          accept="application/pdf,image/png,image/jpeg"
          onChange={(e) => setFile(e.target.files?.[0] ?? null)}
          className="block w-full text-sm file:mr-3 file:rounded-lg file:border file:border-line file:bg-surface file:px-3 file:py-2 file:text-sm"
        />
      </Field>
      <Field label="Title (optional)" htmlFor={`t-${path}`}><Input id={`t-${path}`} value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
      <Button type="submit" variant="secondary" loading={send.isPending} disabled={!file}>
        <Paperclip className="h-4 w-4" aria-hidden /> {label}
      </Button>
      {error ? <p role="alert" className="text-sm text-danger sm:col-span-3">{error}</p> : null}
    </form>
  );
}

/** Measured parameters, report text and value of one result. */
export function ResultView({ r }: { r: LabResult }) {
  return (
    <div className="space-y-2">
      {r.components.length ? (
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-xs uppercase tracking-wide text-muted">
              <th className="py-1 font-semibold">Parameter</th><th className="py-1 font-semibold">Result</th><th className="py-1 font-semibold">Reference</th><th className="py-1 font-semibold" />
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {r.components.map((c) => (
              <tr key={c.id}>
                <td className="py-1">{c.name}{c.code ? <span className="ml-1 text-xs text-muted">LOINC {c.code}</span> : null}</td>
                <td className="py-1 font-medium">{c.value} {c.unit ?? ''}</td>
                <td className="py-1 text-muted">{c.referenceRange ?? ''}</td>
                <td className="py-1">{c.flag && c.flag !== 'NORMAL' ? <Badge tone={flagTone(c.flag)}>{c.flag}</Badge> : null}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : !r.conclusion || r.value !== r.conclusion ? (
        <p className="text-sm">
          <span className="font-medium">{r.value} {r.unit ?? ''}</span>
          {r.referenceRange ? <span className="text-muted"> (ref {r.referenceRange})</span> : null}
          {r.flag && r.flag !== 'NORMAL' ? <Badge tone={flagTone(r.flag)} className="ml-2">{r.flag}</Badge> : null}
        </p>
      ) : null}
      {r.conclusion ? <p className="whitespace-pre-wrap text-sm"><span className="font-semibold">Report: </span>{r.conclusion}</p> : null}
      {r.amendmentReason ? <p className="text-xs text-muted">Amended: {r.amendmentReason}</p> : null}
    </div>
  );
}

type Row = { name: string; code: string; value: string; unit: string; referenceRange: string; flag: string };
const blankRow = (): Row => ({ name: '', code: '', value: '', unit: '', referenceRange: '', flag: '' });

/** Enter or amend a result: parameters (with optional LOINC codes), a written report, or both. */
function ResultForm({ order, amend, onDone }: { order: LabOrderDetail; amend: boolean; onDone: () => void }) {
  const prev = amend ? order.results[0] : undefined;
  const [rows, setRows] = useState<Row[]>(
    prev?.components.length
      ? prev.components.map((c) => ({ name: c.name, code: c.code ?? '', value: c.value, unit: c.unit ?? '', referenceRange: c.referenceRange ?? '', flag: c.flag ?? '' }))
      : order.category === 'IMAGING' ? [] : [blankRow()],
  );
  const [conclusion, setConclusion] = useState(prev?.conclusion ?? '');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const filled = rows.filter((r) => r.name.trim() || r.value.trim());
  const save = useMutation({
    mutationFn: () =>
      apiRequest(`lab-orders/${order.id}/${amend ? 'amend-result' : 'result'}`, {
        method: 'POST',
        body: {
          components: filled.length
            ? filled.map((r) => ({
                name: r.name.trim(), value: r.value.trim(), code: r.code.trim() || undefined, unit: r.unit.trim() || undefined,
                referenceRange: r.referenceRange.trim() || undefined, flag: r.flag || undefined,
              }))
            : undefined,
          conclusion: conclusion.trim() || undefined,
          reason: amend ? reason.trim() : undefined,
        },
      }),
    onSuccess: onDone,
    onError: (e: Error) => setError(e.message),
  });
  const set = (i: number, k: keyof Row, v: string) => setRows((s) => s.map((r, n) => (n === i ? { ...r, [k]: v } : r)));
  const incomplete = filled.some((r) => !r.name.trim() || !r.value.trim());
  const badCode = filled.find((r) => r.code.trim() && !/^\d{1,7}-\d$/.test(r.code.trim()));

  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (!filled.length && !conclusion.trim()) return setError('Enter the parameters or the report text');
        if (incomplete) return setError('Each parameter needs a name and a value');
        if (badCode) return setError(`"${badCode.code}" is not a LOINC code (e.g. 718-7)`);
        setError(null);
        save.mutate();
      }}
    >
      <div className="space-y-2">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted">Parameters</p>
        {rows.map((r, i) => (
          <div key={i} className="grid grid-cols-2 gap-2 sm:grid-cols-[2fr_1fr_1fr_1fr_1.2fr_1fr_auto]">
            <Input aria-label={`Parameter ${i + 1} name`} placeholder="Name" value={r.name} onChange={(e) => set(i, 'name', e.target.value)} />
            <Input aria-label={`Parameter ${i + 1} LOINC`} placeholder="LOINC" value={r.code} onChange={(e) => set(i, 'code', e.target.value)} />
            <Input aria-label={`Parameter ${i + 1} value`} placeholder="Value" value={r.value} onChange={(e) => set(i, 'value', e.target.value)} />
            <Input aria-label={`Parameter ${i + 1} unit`} placeholder="Unit" value={r.unit} onChange={(e) => set(i, 'unit', e.target.value)} />
            <Input aria-label={`Parameter ${i + 1} reference`} placeholder="Reference" value={r.referenceRange} onChange={(e) => set(i, 'referenceRange', e.target.value)} />
            <Select aria-label={`Parameter ${i + 1} flag`} value={r.flag} onChange={(e) => set(i, 'flag', e.target.value)}>
              {FLAGS.map((f) => <option key={f} value={f}>{f ? f.charAt(0) + f.slice(1).toLowerCase() : 'Flag'}</option>)}
            </Select>
            <Button type="button" variant="ghost" size="sm" aria-label={`Remove parameter ${i + 1}`} onClick={() => setRows((s) => s.filter((_, n) => n !== i))}>
              <Trash2 className="h-4 w-4" aria-hidden />
            </Button>
          </div>
        ))}
        <Button type="button" variant="ghost" size="sm" onClick={() => setRows((s) => [...s, blankRow()])} disabled={rows.length >= 50}>
          <Plus className="h-4 w-4" aria-hidden /> Add parameter
        </Button>
      </div>
      <Field label={order.category === 'IMAGING' ? 'Report / impression' : 'Report text (optional)'} htmlFor="concl">
        <Textarea id="concl" rows={4} value={conclusion} onChange={(e) => setConclusion(e.target.value)} />
      </Field>
      {amend ? <Field label="Reason for the amendment" htmlFor="amReason"><Input id="amReason" value={reason} onChange={(e) => setReason(e.target.value)} /></Field> : null}
      {error ? <p role="alert" className="text-sm text-danger">{error}</p> : null}
      <Button type="submit" loading={save.isPending} disabled={amend && reason.trim().length < 5}>{amend ? 'Save amendment' : 'Save result'}</Button>
    </form>
  );
}

/** The lab's working view of one order: stage changes, result entry, files and approval. */
export function LabOrderPanel({ orderId, meId, canApprove, onChanged }: { orderId: string; meId: string; canApprove: boolean; onChanged: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [amending, setAmending] = useState(false);
  const q = useQuery({ queryKey: ['lab-order', orderId], queryFn: () => apiRequest<LabOrderDetail>(`lab-orders/${orderId}`) });
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['lab-order', orderId] });
    onChanged();
  };
  const step = useMutation({
    mutationFn: (path: string) => apiRequest(`lab-orders/${orderId}/${path}`, { method: 'POST', body: {} }),
    onSuccess: refresh,
    onError: (e: Error) => toast.error(e.message),
  });
  if (q.isError) return <ErrorState message={(q.error as Error).message} onRetry={() => void q.refetch()} />;
  if (!q.data) return <Skeleton className="h-48" />;
  const o = q.data;
  const r = o.results[0];
  const filesOpen = o.status === 'IN_PROCESS' || o.status === 'RESULT_ENTERED';

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="font-semibold">{o.testName}</span>
        {o.testCode ? <span className="text-muted">({o.testCode})</span> : null}
        <Badge tone="info">{CATEGORY_LABELS[o.category]}</Badge>
        <StatusBadge status={o.status} />
        {o.priority !== 'ROUTINE' ? <Badge tone="danger">{o.priority}</Badge> : null}
      </div>
      {o.encounter ? <p className="text-sm text-muted">{o.encounter.patient.fullName} · {o.encounter.patient.uhid}</p> : null}

      {o.status === 'ORDERED' ? <Button loading={step.isPending} onClick={() => step.mutate('collect-sample')}>Mark sample collected</Button> : null}
      {o.status === 'SAMPLE_COLLECTED' ? <Button loading={step.isPending} onClick={() => step.mutate('start-processing')}>Start processing</Button> : null}

      {o.status === 'IN_PROCESS' ? <ResultForm order={o} amend={false} onDone={refresh} /> : null}
      {r && o.status !== 'IN_PROCESS' && !amending ? <ResultView r={r} /> : null}
      {o.status === 'RESULT_ENTERED' && canApprove ? (
        r?.enteredById === meId
          ? <p className="text-sm text-muted">A different team member must approve this result.</p>
          : <Button loading={step.isPending} onClick={() => step.mutate('approve')}>Approve result</Button>
      ) : null}
      {o.status === 'APPROVED' ? (
        amending ? <ResultForm order={o} amend onDone={() => { setAmending(false); refresh(); }} />
          : <Button variant="secondary" onClick={() => setAmending(true)}>Amend result</Button>
      ) : null}

      <div className="space-y-2 border-t border-line pt-3">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted">Report files</p>
        <AttachmentList items={o.attachments} canRemove={(a) => filesOpen && a.uploadedById === meId} onRemoved={refresh} />
        {filesOpen ? <UploadForm path={`lab-orders/${o.id}/attachments`} onDone={refresh} /> : null}
        {o.status === 'APPROVED' ? <p className="text-xs text-muted">Files are locked once approved; amend the result to change them.</p> : null}
      </div>
    </div>
  );
}

interface EncounterReportsData {
  id: string; status: string; labOrders: LabOrderDetail[]; attachments: Attachment[];
}

/** Investigations and documents of one visit, for clinicians. */
export function EncounterReports({ encounterId, meId, canUpload }: { encounterId: string; meId: string; canUpload: boolean }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['encounter-reports', encounterId], queryFn: () => apiRequest<EncounterReportsData>(`encounters/${encounterId}`) });
  const refresh = () => void qc.invalidateQueries({ queryKey: ['encounter-reports', encounterId] });
  if (q.isError) return <ErrorState message={(q.error as Error).message} onRetry={() => void q.refetch()} />;
  if (!q.data) return <Skeleton className="h-48" />;
  const e = q.data;
  const open = e.status === 'OPEN';

  return (
    <div className="space-y-5">
      <section className="space-y-3">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">Investigations</h3>
        {e.labOrders.length === 0 ? <p className="text-sm text-muted">None ordered</p> : null}
        {e.labOrders.map((o) => (
          <div key={o.id} className="space-y-2 rounded-lg border border-line p-3">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="font-semibold">{o.testName}</span>
              <Badge tone="info">{CATEGORY_LABELS[o.category]}</Badge>
              <StatusBadge status={o.status} />
            </div>
            {o.results[0] ? <ResultView r={o.results[0]} /> : (
              <p className="text-sm text-muted">{o.status === 'CANCELLED' ? 'Cancelled' : 'The report appears here once the laboratory approves it.'}</p>
            )}
            {o.attachments.length ? <AttachmentList items={o.attachments} /> : null}
          </div>
        ))}
      </section>
      <section className="space-y-2">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">Documents added during the visit</h3>
        <AttachmentList items={e.attachments} canRemove={(a) => open && a.uploadedById === meId} onRemoved={refresh} />
        {open && canUpload ? <UploadForm path={`encounters/${e.id}/attachments`} onDone={refresh} label="Add document" /> : null}
      </section>
    </div>
  );
}
