'use client';

import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, ShieldCheck, XCircle } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Card, CardHeader } from '@/components/ui/card';
import { ErrorState, Skeleton } from '@/components/ui/states';
import { apiRequest } from '@/lib/client-api';

interface AbdmStatus {
  mode: 'mock' | 'sandbox' | 'production';
  adapterImplemented: boolean;
  connected: boolean;
  certified: boolean;
  credentialsConfigured: boolean;
  callbackConfigured: boolean;
  message: string;
}

function Check({ ok, label }: { ok: boolean; label: string }) {
  return (
    <li className="flex items-center justify-between rounded-lg border border-line px-3 py-2.5 text-sm">
      <span>{label}</span>
      <span className={`inline-flex items-center gap-1.5 font-medium ${ok ? 'text-success' : 'text-muted'}`}>
        {ok ? <CheckCircle2 className="h-4 w-4" aria-hidden /> : <XCircle className="h-4 w-4" aria-hidden />}
        {ok ? 'Yes' : 'No'}
      </span>
    </li>
  );
}

export function AbdmStatusCard() {
  const q = useQuery({
    queryKey: ['abdm-status'],
    queryFn: ({ signal }) => apiRequest<AbdmStatus>('abdm/status', { signal }),
  });

  if (q.isError) {
    return (
      <Card className="mb-4">
        <ErrorState message={(q.error as Error).message} onRetry={() => void q.refetch()} />
      </Card>
    );
  }
  if (!q.data) return <Skeleton className="mb-4 h-48" />;
  const s = q.data;

  return (
    <Card className="mb-4">
      <CardHeader
        title="Integration status"
        action={
          s.mode === 'mock' ? <Badge tone="warning">Mock mode, synthetic only</Badge> : <Badge tone="neutral">{s.mode}</Badge>
        }
      />
      <div className="space-y-4 p-5">
        <div className="flex items-start gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-muted">
            <ShieldCheck className="h-5 w-5" aria-hidden />
          </span>
          <p className="text-sm text-muted">{s.message}</p>
        </div>
        <ul className="grid gap-2 sm:grid-cols-2">
          <Check ok={s.connected} label="Connected to ABDM" />
          <Check ok={s.certified} label="ABDM certified" />
          <Check ok={s.adapterImplemented} label={`${s.mode === 'mock' ? 'Mock' : s.mode} adapter implemented`} />
          <Check ok={s.credentialsConfigured} label="Client credentials configured" />
          <Check ok={s.callbackConfigured} label="Callback URL configured" />
        </ul>
      </div>
    </Card>
  );
}
