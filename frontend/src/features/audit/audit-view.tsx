'use client';

import { Search } from 'lucide-react';
import { useState } from 'react';
import { TenantPicker } from '@/components/pickers';
import { Card, PageHeader } from '@/components/ui/card';
import { DataTable, type Column } from '@/components/ui/data-table';
import { Input, Select } from '@/components/ui/form';
import { formatDateTime, humanizeAction } from '@/lib/format';
import { useDebounced, useList } from '@/lib/hooks';
import type { AuditRow } from '@/lib/types';

const RESOURCE_TYPES = ['User', 'Tenant', 'Facility', 'Patient', 'Appointment', 'Encounter', 'Invoice', 'Prescription', 'LabOrder'];

export function AuditView({ isPlatform }: { isPlatform: boolean }) {
  const [tenantId, setTenantId] = useState('');
  const [action, setAction] = useState('');
  const [resourceType, setResourceType] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [page, setPage] = useState(1);
  const debounced = useDebounced(action.trim());

  const list = useList<AuditRow>('audit-logs', {
    tenantId: isPlatform ? tenantId || undefined : undefined,
    action: debounced || undefined,
    resourceType: resourceType || undefined,
    // Whole-day bounds in IST.
    from: from ? new Date(`${from}T00:00:00+05:30`).toISOString() : undefined,
    to: to ? new Date(`${to}T23:59:59+05:30`).toISOString() : undefined,
    page,
    pageSize: 15,
  });
  const reset = () => setPage(1);

  const columns: Column<AuditRow>[] = [
    { key: 'time', header: 'Timestamp', cell: (a) => <span className="whitespace-nowrap">{formatDateTime(a.createdAt)}</span> },
    {
      key: 'actor',
      header: 'Actor',
      cell: (a) =>
        a.user ? (
          <div>
            <p className="font-medium">{a.user.fullName}</p>
            <p className="text-xs text-muted">{a.user.email}</p>
          </div>
        ) : (
          <span className="text-muted">System</span>
        ),
    },
    {
      key: 'action',
      header: 'Action',
      cell: (a) => (
        <div>
          <p>{humanizeAction(a.action)}</p>
          <code className="text-[11px] text-muted">{a.action}</code>
        </div>
      ),
    },
    { key: 'entity', header: 'Entity', cell: (a) => a.resourceType },
    { key: 'ref', header: 'Reference', cell: (a) => (a.resourceId ? <code className="text-xs">{a.resourceId.slice(0, 8)}…</code> : '—') },
    { key: 'corr', header: 'Request ID', cell: (a) => (a.correlationId ? <code className="text-xs">{a.correlationId.slice(0, 8)}…</code> : '—') },
  ];

  return (
    <div>
      <PageHeader title="Audit Logs" description="Security-relevant events recorded by the system. Entries cannot be edited." />
      <Card>
        <div className="flex flex-wrap gap-3 border-b border-line p-4">
          {isPlatform ? <TenantPicker label="Hospital" value={tenantId} onChange={(v) => { setTenantId(v); reset(); }} /> : null}
          <div className="relative min-w-48 flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
            <Input
              aria-label="Action starts with"
              placeholder="Action, e.g. auth.login"
              className="pl-9"
              value={action}
              onChange={(e) => { setAction(e.target.value); reset(); }}
            />
          </div>
          <Select aria-label="Entity type" value={resourceType} onChange={(e) => { setResourceType(e.target.value); reset(); }} className="w-44">
            <option value="">All entities</option>
            {RESOURCE_TYPES.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </Select>
          <Input aria-label="From date" type="date" value={from} onChange={(e) => { setFrom(e.target.value); reset(); }} className="w-40" />
          <Input aria-label="To date" type="date" value={to} onChange={(e) => { setTo(e.target.value); reset(); }} className="w-40" />
        </div>
        <DataTable
          columns={columns}
          rows={list.data?.items}
          rowKey={(a) => a.id}
          loading={list.isLoading || list.isFetching}
          error={list.isError ? (list.error as Error).message : null}
          onRetry={() => void list.refetch()}
          emptyTitle="No audit entries match"
          emptyDescription="Adjust the filters or date range."
          page={page}
          pageSize={15}
          total={list.data?.total ?? 0}
          onPageChange={setPage}
        />
      </Card>
    </div>
  );
}
