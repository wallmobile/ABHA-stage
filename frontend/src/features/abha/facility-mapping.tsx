'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { Input, Select } from '@/components/ui/form';
import { ConfirmDialog } from '@/components/ui/modal';
import { EmptyState, ErrorState } from '@/components/ui/states';
import { useToast } from '@/components/ui/toast';
import { apiRequest, type Paged } from '@/lib/client-api';

interface Facility { id: string; name: string; hipId: string | null }

/** Platform only: map each hospital facility to its Health Facility Registry ID. */
export function FacilityMapping() {
  const toast = useToast();
  const qc = useQueryClient();
  const [tenantId, setTenantId] = useState('');
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [confirm, setConfirm] = useState<{ facility: Facility; hipId: string } | null>(null);
  const tenants = useQuery({ queryKey: ['abdm-tenants'], queryFn: () => apiRequest<Paged<{ id: string; name: string }>>('tenants', { query: { pageSize: 100 } }) });
  const config = useQuery({
    queryKey: ['abdm-mapping', tenantId],
    queryFn: () => apiRequest<{ facilities: Facility[] }>('abdm/scan-share/config', { query: { tenantId } }),
    enabled: !!tenantId,
  });
  const save = useMutation({
    mutationFn: (v: { facility: Facility; hipId: string }) => apiRequest(`abdm/facilities/${v.facility.id}`, { method: 'PUT', body: { hipId: v.hipId } }),
    onSuccess: () => {
      toast.success('Facility mapped');
      setConfirm(null);
      void qc.invalidateQueries({ queryKey: ['abdm-mapping'] });
    },
    onError: (e: Error) => {
      setConfirm(null);
      toast.error(e.message);
    },
  });

  return (
    <Card className="mb-4">
      <CardHeader title="Facility mapping (Health Facility Registry ID)" />
      <div className="space-y-3 p-5">
        <Select aria-label="Hospital" className="max-w-sm" value={tenantId} onChange={(e) => setTenantId(e.target.value)}>
          <option value="">Select a hospital</option>
          {tenants.data?.items.map((t) => (
            <option key={t.id} value={t.id}>{t.name}</option>
          ))}
        </Select>
        {config.isError ? <ErrorState message={(config.error as Error).message} /> : null}
        {config.data?.facilities.length === 0 ? <EmptyState title="This hospital has no active facilities" /> : null}
        {config.data?.facilities.map((f) => (
          <div key={f.id} className="flex flex-wrap items-center gap-2 text-sm">
            <span className="w-48 font-medium">{f.name}</span>
            <Input
              aria-label={`Registry ID for ${f.name}`} className="max-w-xs" value={drafts[f.id] ?? f.hipId ?? ''}
              onChange={(e) => setDrafts({ ...drafts, [f.id]: e.target.value.trim() })}
            />
            <Button size="sm" disabled={!drafts[f.id] || drafts[f.id] === f.hipId} onClick={() => setConfirm({ facility: f, hipId: drafts[f.id]! })}>Save</Button>
          </div>
        ))}
      </div>
      <ConfirmDialog
        open={!!confirm} title="Confirm facility ID" confirmLabel="Map facility" loading={save.isPending}
        message={confirm ? `Patient profiles shared with ${confirm.hipId} will be delivered to ${confirm.facility.name}. Check the ID against the registry.` : ''}
        onClose={() => setConfirm(null)} onConfirm={() => confirm && save.mutate(confirm)}
      />
    </Card>
  );
}

interface LogRow { id: string; createdAt: string; direction: string; operation: string; environment: string; requestId: string; httpStatus: number | null; errorCode: string | null; durationMs: number }

export function IntegrationLog() {
  const q = useQuery({ queryKey: ['abdm-logs'], queryFn: () => apiRequest<Paged<LogRow>>('abdm/logs', { query: { pageSize: 25 } }) });
  return (
    <Card className="mb-4">
      <CardHeader title="Recent ABDM requests" />
      <div className="overflow-x-auto p-5">
        {q.isError ? <ErrorState message={(q.error as Error).message} onRetry={() => void q.refetch()} /> : null}
        {q.data?.items.length === 0 ? <EmptyState title="No requests yet" /> : null}
        {q.data?.items.length ? (
          <table className="w-full text-left text-xs">
            <thead className="text-muted">
              <tr>{['Time', 'Direction', 'Operation', 'Mode', 'Status', 'Error', 'ms', 'Request ID'].map((h) => <th key={h} className="py-1 pr-3 font-medium">{h}</th>)}</tr>
            </thead>
            <tbody>
              {q.data.items.map((r) => (
                <tr key={r.id} className="border-t border-line/70">
                  <td className="py-1 pr-3 whitespace-nowrap">{new Date(r.createdAt).toLocaleString('en-IN')}</td>
                  <td className="pr-3">{r.direction}</td>
                  <td className="pr-3">{r.operation}</td>
                  <td className="pr-3">{r.environment}</td>
                  <td className="pr-3">{r.httpStatus ?? '—'}</td>
                  <td className="pr-3 text-danger">{r.errorCode}</td>
                  <td className="pr-3">{r.durationMs}</td>
                  <td className="font-mono">{r.requestId}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
      </div>
    </Card>
  );
}
