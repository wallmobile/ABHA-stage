'use client';

import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Badge, type Tone } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { Select } from '@/components/ui/form';
import { ErrorState, Skeleton } from '@/components/ui/states';
import { apiRequest } from '@/lib/client-api';
import { formatDateTime, timeAgo } from '@/lib/format';

interface Attention { code: string; severity: 'critical' | 'warning' | 'info'; count: number | null; message: string; hint: string }
interface Snapshot {
  generatedAt: string; windowHours: number; scope: 'tenant' | 'platform'; attention: Attention[];
  readiness: {
    mode: string; credentialsConfigured: boolean; callbackConfigured: boolean; dataKeyConfigured: boolean; disabledReason: string | null; jobsEnabled: boolean;
    otpSenderConfigured: boolean; otpSenderReason: string | null; officialValidatorConfigured: boolean; dataPushHosts: string[] | null; lastSuccessfulCallAt: string | null;
    facilities: { id: string; name: string; hipId: string | null }[];
  };
  traffic: {
    outbound: { operation: string; calls: number; failed: number; avgMs: number; lastAt: string | null }[];
    inbound: { operation: string; requests: number; lastAt: string | null }[];
    rejections: { code: string; count: number }[];
  };
  waiting: {
    unansweredCalls: { id: string; requestId: string; operation: string; sentAt: string }[]; noAnswerInWindow: number;
    refused: { operation: string; code: string | null; kind: string; count: number; lastAt: string | null }[];
    inboundUnanswered: { id: string; requestId: string; kind: string; receivedAt: string }[]; ourAnswerRefused: number;
  };
  linking: { visits: number; withRecords: number; byStatus: Record<string, number>; notFindableElsewhere: number; failureReasons: { reason: string; count: number }[] };
  transfers: { byStatus: Record<string, number>; failureReasons: { reason: string; count: number }[] };
  consents: { byStatus: Record<string, number>; grantedButPastEnd: number };
  documents: { current: number; precheckFailed: number; validationFailed: number; notValidated: number; topIssues: { issue: string; count: number }[] };
  queue: { byType: { type: string; pending: number; running: number; failed: number; oldestPendingAt: string | null }[]; recentFailures: { id: string; type: string; lastError: string | null; attempts: number; createdAt: string }[] } | null;
}

const SEVERITY: Record<Attention['severity'], [string, Tone]> = { critical: ['Act now', 'danger'], warning: ['Check', 'warning'], info: ['For information', 'neutral'] };
const OP: Record<string, string> = {
  'm2.link-token': 'Link token', 'm2.link-carecontext': 'Link visits', 'm2.context-notify': 'New record on a linked visit', 'm2.sms-notify': 'SMS with a link',
  'm2.on_discover': 'Answer: patient search', 'm2.on_init': 'Answer: patient chose visits', 'm2.on_confirm': 'Answer: OTP confirmation', 'm2.on_consent_notify': 'Answer: consent notice',
  'm2.on_hi_request': 'Answer: records requested', 'm2.hi-notify': 'Transfer result to ABDM', 'm2.hi-transfer': 'Records pushed to the requester',
  'gateway.session': 'Gateway sign-in', 'share.on-share': 'Answer: scan and share', 'share.callback': 'Scan and share (in)',
  LINK_TOKEN: 'Link token', LINK_CARE_CONTEXT: 'Link visits', CONTEXT_NOTIFY: 'New record on a linked visit', SMS_NOTIFY: 'SMS with a link',
  'hip/token/on-generate-token': 'Link token (ABDM\'s answer)', 'link/on_carecontext': 'Linking of visits (ABDM\'s answer)', 'links/context/on-notify': 'New-record notice (ABDM\'s answer)',
  'patients/sms/on-notify': 'SMS with a link (ABDM\'s answer)', 'hip/patient/care-context/discover': 'Patient searched for this facility', 'hip/link/care-context/init': 'Patient chose visits to link',
  'hip/link/care-context/confirm': 'Patient confirmed with the OTP', 'consent/request/hip/notify': 'Consent notice', 'hip/health-information/request': 'Records requested',
  DISCOVER: 'Patient search', LINK_INIT: 'Patient chose visits', LINK_CONFIRM: 'OTP confirmation', CONSENT_NOTIFY: 'Consent notice', HI_REQUEST: 'Records requested',
};
const opName = (op: string) => OP[op] ?? OP[op.replace(/^m2\.(callback|inbound)\./, '')] ?? op.replace(/^m2\.(callback|inbound)\./, '').replace(/^m2\./, '');
const yes = (ok: boolean, no: string): [string, Tone] => (ok ? ['Ready', 'success'] : [no, 'danger']);

function Section({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <Card className="mb-4">
      <div className="border-b border-line p-4">
        <p className="font-semibold">{title}</p>
        {hint ? <p className="text-xs text-muted">{hint}</p> : null}
      </div>
      <div className="p-4">{children}</div>
    </Card>
  );
}
const Stat = ({ label, value, tone }: { label: string; value: number | string; tone?: Tone }) => (
  <div>
    <dt className="text-xs text-muted">{label}</dt>
    <dd className={`text-2xl font-semibold ${tone === 'danger' ? 'text-danger' : tone === 'warning' ? 'text-warning' : ''}`}>{value}</dd>
  </div>
);
const Empty = ({ children }: { children: React.ReactNode }) => <p className="text-sm text-muted">{children}</p>;

/** ABDM monitoring: what needs attention first, then the facts behind it. Everything comes from this system's own records. */
export function MonitoringDashboard({ isPlatform }: { isPlatform: boolean }) {
  const [hours, setHours] = useState('24');
  const q = useQuery({
    queryKey: ['abdm-monitoring', hours], queryFn: () => apiRequest<Snapshot>('abdm/monitoring', { query: { hours } }), refetchInterval: 30_000,
  });
  if (q.isError) return <Card className="mb-4"><ErrorState message={(q.error as Error).message} onRetry={() => void q.refetch()} /></Card>;
  if (!q.data) return <Skeleton className="mb-4 h-48" />;
  const d = q.data;
  const r = d.readiness;
  const n = (o: Record<string, number>, k: string) => o[k] ?? 0;
  const checks: [string, string, Tone][] = [
    ['Mode', r.mode === 'mock' ? 'Simulated: nothing leaves this server' : r.mode, r.mode === 'mock' ? 'warning' : 'info'],
    ...(r.mode !== 'mock' ? [
      ['Gateway credentials', ...yes(r.credentialsConfigured, 'Not set')],
      ['Callback address', ...yes(r.callbackConfigured, 'Not set')],
    ] as [string, string, Tone][] : []),
    ['Data encryption key', ...yes(r.dataKeyConfigured, 'Not set')],
    ['Background jobs', ...yes(r.jobsEnabled, 'Switched off')],
    ['Linking OTP by SMS', ...(r.mode === 'mock' && r.otpSenderConfigured ? (['Simulated', 'warning'] as [string, Tone]) : yes(r.otpSenderConfigured, 'No SMS provider'))],
    ['Official FHIR validator', r.officialValidatorConfigured ? 'Configured' : 'Not configured (structural check only)', r.officialValidatorConfigured ? 'success' : 'warning'],
    ['Records may be sent to', r.dataPushHosts ? r.dataPushHosts.join(', ') : 'Any public HTTPS host (simulator only)', r.dataPushHosts ? 'info' : 'warning'],
    ...(r.mode !== 'mock' ? [['Last successful call to ABDM', r.lastSuccessfulCallAt ? timeAgo(r.lastSuccessfulCallAt) : 'None yet', r.lastSuccessfulCallAt ? 'success' : 'warning']] as [string, string, Tone][] : []),
  ];

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted">Updated {formatDateTime(d.generatedAt)} · refreshes every 30 seconds{isPlatform ? ' · all hospitals' : ''}</p>
        <Select aria-label="Period" value={hours} onChange={(e) => setHours(e.target.value)} className="w-44">
          <option value="1">Last hour</option><option value="24">Last 24 hours</option><option value="168">Last 7 days</option><option value="720">Last 30 days</option>
        </Select>
      </div>

      <Section title="Needs attention" hint="Most urgent first. Each says what to check.">
        {d.attention.length === 0 ? <Empty>Nothing needs attention.</Empty> : (
          <ul className="space-y-3">
            {d.attention.map((a) => {
              const [label, tone] = SEVERITY[a.severity];
              return (
                <li key={a.code} className="flex flex-wrap items-start gap-2 text-sm">
                  <Badge tone={tone}>{label}</Badge>
                  <div className="min-w-0 flex-1">
                    <p className="font-medium">{a.message}</p>
                    <p className="text-xs text-muted">{a.hint}</p>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Section>

      <Section title="Ready for ABDM?" hint="What is configured here. This is not certification and does not mean ABDM is reachable.">
        <dl className="grid gap-x-8 gap-y-2 sm:grid-cols-2">
          {checks.map(([label, value, tone]) => (
            <div key={label} className="flex items-center justify-between gap-3 text-sm"><dt className="text-muted">{label}</dt><dd><Badge tone={tone}>{value}</Badge></dd></div>
          ))}
        </dl>
        {r.facilities.length ? (
          <ul className="mt-3 space-y-1 border-t border-line pt-3 text-sm">
            {r.facilities.map((f) => (
              <li key={f.id} className="flex items-center justify-between gap-3">
                <span>{f.name}</span>
                {f.hipId ? <span className="flex items-center gap-2"><code className="text-xs text-muted">{f.hipId}</code><Badge tone="success">HFR id mapped</Badge></span> : <Badge tone="warning">No HFR id: nothing is linked or shared</Badge>}
              </li>
            ))}
          </ul>
        ) : null}
      </Section>

      <Section title="Visits and linking" hint="Visits ABDM can find, and what stops the rest.">
        <dl className="grid grid-cols-2 gap-4 sm:grid-cols-5">
          <Stat label="Visits" value={d.linking.visits} />
          <Stat label="With records" value={d.linking.withRecords} />
          <Stat label="Linked with ABDM" value={n(d.linking.byStatus, 'LINKED')} tone="info" />
          <Stat label="Waiting for ABDM" value={n(d.linking.byStatus, 'INITIATED') + n(d.linking.byStatus, 'PENDING_VERIFICATION')} />
          <Stat label="Failed or expired" value={n(d.linking.byStatus, 'FAILED') + n(d.linking.byStatus, 'EXPIRED')} tone={n(d.linking.byStatus, 'FAILED') + n(d.linking.byStatus, 'EXPIRED') ? 'danger' : undefined} />
        </dl>
        <p className="mt-2 text-xs text-muted">{d.linking.notFindableElsewhere} visit{d.linking.notFindableElsewhere === 1 ? '' : 's'} with records cannot be found elsewhere yet.</p>
        {d.linking.failureReasons.length ? (
          <ul className="mt-3 space-y-1 border-t border-line pt-3 text-xs">
            {d.linking.failureReasons.map((x) => <li key={x.reason}><span className="font-medium">{x.count}×</span> {x.reason}</li>)}
          </ul>
        ) : null}
      </Section>

      <Section title="Calls to and from ABDM" hint={`Last ${d.windowHours} hours.`}>
        {d.traffic.outbound.length === 0 && d.traffic.inbound.length === 0 ? <Empty>No traffic in this period.</Empty> : (
          <div className="grid gap-6 lg:grid-cols-2">
            <div>
              <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">We called</p>
              <table className="w-full text-sm">
                <thead><tr className="text-left text-xs text-muted"><th className="py-1 font-medium">Call</th><th className="font-medium">Calls</th><th className="font-medium">Failed</th><th className="font-medium">Avg</th><th className="font-medium">Last</th></tr></thead>
                <tbody className="divide-y divide-line">
                  {d.traffic.outbound.map((o) => (
                    <tr key={o.operation}><td className="py-1">{opName(o.operation)}</td><td>{o.calls}</td><td className={o.failed ? 'text-danger' : ''}>{o.failed}</td><td>{o.avgMs} ms</td><td className="text-muted">{o.lastAt ? timeAgo(o.lastAt) : ''}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div>
              <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">ABDM called us</p>
              <table className="w-full text-sm">
                <thead><tr className="text-left text-xs text-muted"><th className="py-1 font-medium">Request</th><th className="font-medium">Received</th><th className="font-medium">Last</th></tr></thead>
                <tbody className="divide-y divide-line">
                  {d.traffic.inbound.map((o) => (
                    <tr key={o.operation}><td className="py-1">{opName(o.operation)}</td><td>{o.requests}</td><td className="text-muted">{o.lastAt ? timeAgo(o.lastAt) : ''}</td></tr>
                  ))}
                </tbody>
              </table>
              {d.traffic.rejections.length ? (
                <p className="mt-2 text-xs text-muted">Rejected by our checks: {d.traffic.rejections.map((x) => `${x.code} ×${x.count}`).join(', ')}</p>
              ) : null}
            </div>
          </div>
        )}
      </Section>

      <Section title="Waiting and refused" hint="Calls ABDM never answered, requests we have not answered, and what ABDM refused.">
        <div className="grid gap-6 lg:grid-cols-2">
          <div>
            <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">ABDM has not answered us ({d.waiting.unansweredCalls.length})</p>
            {d.waiting.unansweredCalls.length === 0 ? <Empty>None.</Empty> : (
              <ul className="space-y-1 text-xs">{d.waiting.unansweredCalls.map((c) => <li key={c.id}>{opName(c.operation)}, sent {timeAgo(c.sentAt)} <code className="text-muted">{c.requestId.slice(0, 8)}</code></li>)}</ul>
            )}
          </div>
          <div>
            <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">We have not answered ABDM ({d.waiting.inboundUnanswered.length})</p>
            {d.waiting.inboundUnanswered.length === 0 ? <Empty>None.</Empty> : (
              <ul className="space-y-1 text-xs">{d.waiting.inboundUnanswered.map((c) => <li key={c.id}>{opName(c.kind)}, received {timeAgo(c.receivedAt)} <code className="text-muted">{c.requestId.slice(0, 8)}</code></li>)}</ul>
            )}
          </div>
        </div>
        {d.waiting.refused.length ? (
          <ul className="mt-3 space-y-1 border-t border-line pt-3 text-xs">
            {d.waiting.refused.map((x, i) => <li key={i}><span className="font-medium">{x.count}×</span> {opName(x.operation)} {x.kind === 'REFUSED' ? 'refused' : 'answered with an error'}{x.code ? ` (${x.code})` : ''}{x.lastAt ? `, last ${timeAgo(x.lastAt)}` : ''}</li>)}
          </ul>
        ) : null}
      </Section>

      <Section title="Consents and transfers" hint={`Transfers in the last ${d.windowHours} hours.`}>
        <dl className="grid grid-cols-2 gap-4 sm:grid-cols-5">
          <Stat label="Consents granted" value={n(d.consents.byStatus, 'GRANTED')} />
          <Stat label="Revoked" value={n(d.consents.byStatus, 'REVOKED')} />
          <Stat label="Records sent" value={n(d.transfers.byStatus, 'TRANSFERRED')} tone="info" />
          <Stat label="In progress" value={n(d.transfers.byStatus, 'ACKNOWLEDGED')} />
          <Stat label="Stopped or refused" value={n(d.transfers.byStatus, 'FAILED') + n(d.transfers.byStatus, 'REFUSED')} tone={n(d.transfers.byStatus, 'FAILED') + n(d.transfers.byStatus, 'REFUSED') ? 'warning' : undefined} />
        </dl>
        {d.transfers.failureReasons.length ? (
          <ul className="mt-3 space-y-1 border-t border-line pt-3 text-xs">{d.transfers.failureReasons.map((x) => <li key={x.reason}><span className="font-medium">{x.count}×</span> {x.reason}</li>)}</ul>
        ) : null}
      </Section>

      <Section title="Health record documents" hint="The FHIR documents ready to share, and what keeps some from being shared.">
        <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          <Stat label="Current documents" value={d.documents.current} />
          <Stat label="Fail the profile check" value={d.documents.precheckFailed} tone={d.documents.precheckFailed ? 'warning' : undefined} />
          <Stat label="Fail the official validator" value={d.documents.validationFailed} tone={d.documents.validationFailed ? 'danger' : undefined} />
          <Stat label="Not validated yet" value={d.documents.notValidated} />
        </dl>
        {d.documents.topIssues.length ? (
          <ul className="mt-3 space-y-1 border-t border-line pt-3 text-xs">{d.documents.topIssues.map((x) => <li key={x.issue}><span className="font-medium">{x.count}×</span> {x.issue}</li>)}</ul>
        ) : null}
      </Section>

      {d.queue ? (
        <Section title="Background job queue" hint="Shared by every hospital, so only the platform sees it.">
          {d.queue.byType.length === 0 ? <Empty>Nothing queued.</Empty> : (
            <table className="w-full text-sm">
              <thead><tr className="text-left text-xs text-muted"><th className="py-1 font-medium">Job</th><th className="font-medium">Waiting</th><th className="font-medium">Running</th><th className="font-medium">Failed</th><th className="font-medium">Oldest waiting</th></tr></thead>
              <tbody className="divide-y divide-line">
                {d.queue.byType.map((t) => (
                  <tr key={t.type}><td className="py-1"><code className="text-xs">{t.type}</code></td><td>{t.pending}</td><td>{t.running}</td><td className={t.failed ? 'text-danger' : ''}>{t.failed}</td><td className="text-muted">{t.oldestPendingAt ? timeAgo(t.oldestPendingAt) : ''}</td></tr>
                ))}
              </tbody>
            </table>
          )}
          {d.queue.recentFailures.length ? (
            <ul className="mt-3 space-y-1 border-t border-line pt-3 text-xs">{d.queue.recentFailures.map((f) => <li key={f.id}><code>{f.type}</code> failed after {f.attempts} tries ({f.lastError ?? 'error'}), {timeAgo(f.createdAt)}</li>)}</ul>
          ) : null}
        </Section>
      ) : null}
    </div>
  );
}
