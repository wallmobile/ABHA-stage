'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Badge, type Tone } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { Select } from '@/components/ui/form';
import { Button } from '@/components/ui/button';
import { ErrorState, Skeleton } from '@/components/ui/states';
import { useToast } from '@/components/ui/toast';
import { formatDateTime } from '@/lib/format';
import { apiRequest } from '@/lib/client-api';
import { useFacilityOptions, type FacilityOption } from '@/lib/hooks';

interface CareContext {
  id: string; kind: 'OPD' | 'IPD'; referenceNumber: string; display: string; isActive: boolean;
  linkStatus: 'NOT_LINKED' | 'INITIATED' | 'PENDING_VERIFICATION' | 'LINKED' | 'FAILED' | 'EXPIRED';
  records: { hiType: string; count: number }[]; problems: number; linkable: boolean;
  linkError: string | null; linkStatusAt: string | null; linkedAt: string | null; smsNotifiedAt: string | null;
}
interface LinkingState {
  abdm: { mode: string; available: boolean; reason: string | null };
  abhaAddress: string | null; smsTo: string | null;
  tokens: { id: string; status: string; requestedAt: string; issuedAt: string | null; expiresAt: string | null; errorCode: string | null; errorMessage: string | null }[];
  inbound: { id: string; requestId: string; kind: string; status: string; outcome: string | null; answerError: string | null; receivedAt: string; answeredAt: string | null }[];
  requests: { id: string; requestId: string; operation: string; status: string; httpStatus: number | null; errorCode: string | null; errorMessage: string | null; sentAt: string; answeredAt: string | null }[];
}
const OPERATION: Record<string, string> = {
  ON_DISCOVER: 'Answering the patient\'s search', ON_INIT: 'Answering the patient\'s choice of visits', ON_CONFIRM: 'Answering the OTP confirmation',
  LINK_TOKEN: 'Asking ABDM for a link token', LINK_CARE_CONTEXT: 'Linking visits', CONTEXT_NOTIFY: 'Telling ABDM about a new record', SMS_NOTIFY: 'SMS with a link to the patient',
};
const INBOUND_KIND: Record<string, string> = { DISCOVER: 'Patient looked for this facility', LINK_INIT: 'Patient chose visits to link', LINK_CONFIRM: 'Patient confirmed with the OTP' };
const OUTCOME: Record<string, string> = {
  MATCHED: 'found the patient, offered their unlinked visits', NO_MATCH: 'no patient matched', AMBIGUOUS: 'more than one patient matched; nothing shown',
  NO_RECORDS: 'no unlinked records to offer', OTP_SENT: 'OTP sent to the patient\'s mobile', LINKED: 'visits linked', ALREADY_LINKED: 'already linked',
  OTP_INVALID: 'wrong OTP', OTP_EXPIRED: 'OTP expired', OTP_ATTEMPTS: 'too many wrong OTPs', OTP_UNAVAILABLE: 'could not send an OTP',
  UNKNOWN_TRANSACTION: 'did not follow a discovery here', UNKNOWN_CONTEXT: 'visits were not offered', UNKNOWN_LINK: 'linking request is not open', BUSY: 'being processed',
};
const REQUEST: Record<string, [string, Tone]> = {
  ACCEPTED: ['accepted, waiting for ABDM\'s answer', 'info'], REFUSED: ['refused', 'danger'], ANSWERED: ['done', 'success'],
  FAILED: ['ABDM answered with an error', 'danger'], NO_ANSWER: ['accepted, then no answer', 'warning'],
};
const LINK: Record<CareContext['linkStatus'], [string, Tone]> = {
  NOT_LINKED: ['Not linked', 'neutral'], INITIATED: ['Linking started', 'info'], PENDING_VERIFICATION: ['Waiting for the patient', 'warning'],
  LINKED: ['Linked with ABDM', 'success'], FAILED: ['Linking failed', 'danger'], EXPIRED: ['Linking expired', 'warning'],
};
const HI_LABELS: Record<string, string> = {
  OPConsultation: 'Consultation', Prescription: 'Prescription', DiagnosticReport: 'Diagnostic report', DischargeSummary: 'Discharge summary',
};

/** A patient's visits as ABDM will see them: the name the patient's app shows, the records behind it, and the link state. */
export function PatientCareContexts({ patientId, canLink = false }: { patientId: string; canLink?: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({
    queryKey: ['care-contexts', patientId],
    queryFn: () => apiRequest<{ items: CareContext[] }>(`patients/${patientId}/care-contexts`),
    // While ABDM has something pending, look again now and then: its answer comes on a callback.
    refetchInterval: (query) => (query.state.data?.items.some((c) => c.linkStatus === 'INITIATED' || c.linkStatus === 'PENDING_VERIFICATION') ? 5000 : false),
  });
  const state = useQuery({ queryKey: ['abdm-linking', patientId], queryFn: () => apiRequest<LinkingState>(`patients/${patientId}/abdm-linking`), refetchInterval: q.data?.items.some((c) => c.linkStatus === 'INITIATED') ? 5000 : false });
  const link = useMutation({
    mutationFn: (id: string) => apiRequest(`care-contexts/${id}/link`, { method: 'POST', body: {} }),
    onSuccess: () => {
      toast.success('Linking started. ABDM answers on its own time; the status updates here.');
      void qc.invalidateQueries({ queryKey: ['care-contexts', patientId] });
      void qc.invalidateQueries({ queryKey: ['abdm-linking', patientId] });
    },
    onError: (e: Error) => toast.error(e.message),
  });
  if (q.isError) return <Card className="mt-4"><ErrorState message={(q.error as Error).message} onRetry={() => void q.refetch()} /></Card>;
  if (!q.data) return <Skeleton className="mt-4 h-24" />;
  if (!q.data.items.length) return null;
  return (
    <Card className="mt-4">
      <div className="border-b border-line p-4">
        <p className="font-semibold">ABDM visits (care contexts)</p>
        <p className="text-xs text-muted">What another facility or the patient&apos;s app will see once linked. Names never carry a diagnosis or result.</p>
        {state.data ? (
          <p className="mt-1 text-xs">
            {!state.data.abdm.available ? <span className="text-danger">ABDM is not available: {state.data.abdm.reason}</span>
              : state.data.abhaAddress ? <>Links to ABHA address <span className="font-medium">{state.data.abhaAddress}</span>. Visits are linked automatically once they have records.</>
                : <>No ABHA address: ABDM sends an SMS with a link to <span className="font-medium">{state.data.smsTo}</span> when a visit gets a record, so the patient can find these visits in their app.</>}
            {state.data.abdm.mode === 'mock' ? <span className="ml-1 text-muted">(simulator: nothing leaves this server)</span> : null}
          </p>
        ) : null}
      </div>
      <ul className="divide-y divide-line">
        {q.data.items.map((c) => {
          const [label, tone] = LINK[c.linkStatus];
          return (
            <li key={c.id} className="px-5 py-3 text-sm">
             <div className="flex flex-wrap items-center justify-between gap-2">
              <span className={c.isActive ? 'font-medium' : 'text-muted line-through'}>{c.display}</span>
              <span className="flex flex-wrap items-center gap-2">
                {c.records.length
                  ? c.records.map((r) => <Badge key={r.hiType} tone="info">{HI_LABELS[r.hiType] ?? r.hiType}{r.count > 1 ? ` ×${r.count}` : ''}</Badge>)
                  : <span className="text-xs text-muted">{c.isActive ? 'No records yet' : 'Cancelled'}</span>}
                {c.problems ? <Badge tone="danger">{c.problems} not shareable</Badge> : null}
                <Badge tone={tone}>{label}</Badge>
                {canLink && c.linkable && state.data?.abhaAddress ? (
                  <Button size="sm" variant="secondary" loading={link.isPending && link.variables === c.id} onClick={() => link.mutate(c.id)}>Link now</Button>
                ) : null}
              </span>
             </div>
              {c.linkError ? <p className="mt-1 text-xs text-danger">{c.linkError}</p> : null}
              {c.linkStatus === 'INITIATED' && c.linkStatusAt ? <p className="mt-1 text-xs text-muted">Waiting for ABDM since {formatDateTime(c.linkStatusAt)}</p> : null}
              {c.linkedAt ? <p className="mt-1 text-xs text-muted">Linked {formatDateTime(c.linkedAt)}</p> : null}
              {c.smsNotifiedAt ? <p className="mt-1 text-xs text-muted">SMS with a link sent {formatDateTime(c.smsNotifiedAt)}</p> : null}
            </li>
          );
        })}
      </ul>
      {state.data?.inbound.length ? (
        <details className="border-t border-line px-5 py-3 text-sm">
          <summary className="cursor-pointer text-xs font-semibold uppercase tracking-wide text-muted">Requests from the patient&apos;s app ({state.data.inbound.length})</summary>
          <ul className="mt-2 space-y-1">
            {state.data.inbound.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-2 text-xs">
                <span className="text-muted">{formatDateTime(r.receivedAt)}</span>
                <span className="font-medium">{INBOUND_KIND[r.kind] ?? r.kind}</span>
                <Badge tone={r.status === 'ANSWERED' ? 'success' : r.status === 'RECEIVED' ? 'warning' : 'danger'}>
                  {r.status === 'RECEIVED' ? 'asked, not answered yet' : r.status === 'ANSWERED' ? 'answered' : 'our answer was not accepted'}
                </Badge>
                {r.outcome ? <span>{OUTCOME[r.outcome] ?? r.outcome}</span> : null}
                {r.answerError ? <span className="text-danger">{r.answerError}</span> : null}
                <code className="text-muted" title="REQUEST-ID">{r.requestId.slice(0, 8)}</code>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {state.data?.requests.length ? (
        <details className="border-t border-line px-5 py-3 text-sm">
          <summary className="cursor-pointer text-xs font-semibold uppercase tracking-wide text-muted">ABDM calls for this patient ({state.data.requests.length})</summary>
          <ul className="mt-2 space-y-1">
            {state.data.requests.map((r) => {
              const [what, tone] = REQUEST[r.status] ?? [r.status, 'neutral' as Tone];
              return (
                <li key={r.id} className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="text-muted">{formatDateTime(r.sentAt)}</span>
                  <span className="font-medium">{OPERATION[r.operation] ?? r.operation}</span>
                  <Badge tone={tone}>{what}</Badge>
                  {r.errorCode || r.errorMessage ? <span className="text-danger">{[r.errorCode, r.errorMessage].filter(Boolean).join(': ')}</span> : null}
                  <code className="text-muted" title="REQUEST-ID">{r.requestId.slice(0, 8)}</code>
                </li>
              );
            })}
          </ul>
        </details>
      ) : null}
    </Card>
  );
}

interface ConsentRow {
  id: string; artefactId: string; status: string; effectiveStatus: string; signature: string; hiuName: string; purposeText: string; hiTypes: string[];
  rangeFrom: string; rangeTo: string; expiresAt: string; receivedAt: string; statusChangedAt: string; careContexts: number;
  transfers: { id: string; transactionId: string; status: string; reason: string | null; pageCount: number; pagesSent: number; requestedAt: string; completedAt: string | null; dataPushHost: string }[];
}
const CONSENT_TONE: Record<string, Tone> = { GRANTED: 'success', REVOKED: 'danger', EXPIRED: 'warning', DENIED: 'danger' };
const TRANSFER: Record<string, [string, Tone]> = {
  ACKNOWLEDGED: ['in progress', 'info'], TRANSFERRED: ['sent', 'success'], FAILED: ['stopped', 'danger'], REFUSED: ['refused', 'danger'],
};
const day = (iso: string) => new Date(iso).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });

/** Consents the patient gave through ABDM (to other facilities' doctors) and what was sent under them. */
export function PatientConsents({ patientId }: { patientId: string }) {
  const q = useQuery({
    queryKey: ['abdm-consents', patientId], queryFn: () => apiRequest<{ consents: ConsentRow[] }>(`patients/${patientId}/abdm-consents`),
    refetchInterval: (query) => (query.state.data?.consents.some((c) => c.transfers.some((t) => t.status === 'ACKNOWLEDGED')) ? 4000 : false),
  });
  if (q.isError) return <Card className="mt-4"><ErrorState message={(q.error as Error).message} onRetry={() => void q.refetch()} /></Card>;
  if (!q.data) return <Skeleton className="mt-4 h-16" />;
  if (!q.data.consents.length) return null;
  return (
    <Card className="mt-4">
      <div className="border-b border-line p-4">
        <p className="font-semibold">Consents and records shared (ABDM)</p>
        <p className="text-xs text-muted">Records leave this system only under a consent the patient gave, and only the visits, record types and dates it covers.</p>
      </div>
      <ul className="divide-y divide-line">
        {q.data.consents.map((c) => (
          <li key={c.id} className="space-y-1 px-5 py-3 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{c.hiuName}</span>
              <Badge tone={CONSENT_TONE[c.effectiveStatus] ?? 'neutral'}>{c.effectiveStatus === 'GRANTED' ? 'Granted' : c.effectiveStatus.charAt(0) + c.effectiveStatus.slice(1).toLowerCase()}</Badge>
              <span className="text-xs text-muted">{c.purposeText} · {c.hiTypes.map((t) => HI_LABELS[t] ?? t).join(', ')} · records from {day(c.rangeFrom)} to {day(c.rangeTo)} · ends {day(c.expiresAt)}</span>
            </div>
            <p className="text-xs text-muted">
              Received {formatDateTime(c.receivedAt)}{c.status !== 'GRANTED' ? `, ${c.status.toLowerCase()} ${formatDateTime(c.statusChangedAt)}` : ''}.{' '}
              <span className="text-warning" title="NHA has not published how to verify the consent artefact's signature">Signature not verified.</span>
            </p>
            {c.transfers.map((t) => {
              const [label, tone] = TRANSFER[t.status] ?? [t.status, 'neutral' as Tone];
              return (
                <p key={t.id} className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="text-muted">{formatDateTime(t.requestedAt)}</span>
                  <span>Records requested</span>
                  <Badge tone={tone}>{label}</Badge>
                  <span>{t.pagesSent} of {t.pageCount} sent to {t.dataPushHost}</span>
                  {t.reason ? <span className="text-danger">{t.reason}</span> : null}
                </p>
              );
            })}
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** Per facility: visits, visits with records, and the ones other facilities cannot find yet (records but no link). */
export function CareContextSummary({ facilities, canListFacilities }: { facilities: FacilityOption[]; canListFacilities: boolean }) {
  const items = useFacilityOptions(facilities, canListFacilities);
  const [chosen, setChosen] = useState('');
  const facilityId = chosen || items[0]?.id || '';
  const q = useQuery({
    queryKey: ['care-context-summary', facilityId], enabled: !!facilityId,
    queryFn: () => apiRequest<{ visits: number; withRecords: number; withoutRecords: number; notFindableElsewhere: number }>('care-contexts/summary', { query: { facilityId } }),
  });
  const stats: [string, number | undefined, string][] = [
    ['Visits', q.data?.visits, 'Outpatient visits and admissions'],
    ['With records', q.data?.withRecords, 'At least one shareable record'],
    ['No records yet', q.data?.withoutRecords, 'Nothing to share for these visits'],
    ['Not findable elsewhere', q.data?.notFindableElsewhere, 'Records exist, but the visit is not linked with ABDM'],
  ];
  return (
    <Card className="mb-4">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line p-4">
        <div>
          <p className="font-semibold">Health records by visit</p>
          <p className="text-xs text-muted">Visits are linked with ABDM automatically once they have records and the patient has a verified ABHA address.</p>
        </div>
        <Select aria-label="Facility" value={facilityId} onChange={(e) => setChosen(e.target.value)} className="w-56">
          {items.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
        </Select>
      </div>
      {q.isError ? <ErrorState message={(q.error as Error).message} onRetry={() => void q.refetch()} /> : (
        <dl className="grid grid-cols-2 gap-4 p-4 sm:grid-cols-4">
          {stats.map(([title, value, hint]) => (
            <div key={title}>
              <dt className="text-xs text-muted">{title}</dt>
              <dd className="text-2xl font-semibold">{value ?? '–'}</dd>
              <dd className="text-xs text-muted">{hint}</dd>
            </div>
          ))}
        </dl>
      )}
    </Card>
  );
}
