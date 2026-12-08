'use client';

import { Search } from 'lucide-react';
import { useState } from 'react';
import { StatusBadge } from '@/components/ui/badge';
import { Card, PageHeader } from '@/components/ui/card';
import { DataTable, type Column } from '@/components/ui/data-table';
import { Input } from '@/components/ui/form';
import { EmptyState, ErrorState } from '@/components/ui/states';
import { formatDateTime } from '@/lib/format';
import { useDebounced, useList } from '@/lib/hooks';
import type { Patient } from '@/lib/types';

interface Encounter {
  id: string;
  status: string;
  startedAt: string;
  completedAt: string | null;
  diagnoses: { description: string; code: string | null; type: string }[];
}

function History({ patient }: { patient: Patient }) {
  const [page, setPage] = useState(1);
  const list = useList<Encounter>(`patients/${patient.id}/encounters`, { page, pageSize: 10 });

  const columns: Column<Encounter>[] = [
    { key: 'date', header: 'Visit', cell: (e) => formatDateTime(e.startedAt) },
    { key: 'status', header: 'Status', cell: (e) => <StatusBadge status={e.status === 'OPEN' ? 'IN_CONSULTATION' : e.status} label={e.status === 'OPEN' ? 'Open' : 'Completed'} /> },
    {
      key: 'dx',
      header: 'Diagnoses',
      cell: (e) =>
        e.diagnoses.length === 0 ? (
          <span className="text-muted">None recorded</span>
        ) : (
          e.diagnoses.map((d) => d.description).join(', ')
        ),
    },
  ];

  return (
    <Card className="mt-4">
      <div className="border-b border-line p-4">
        <p className="font-semibold">{patient.fullName}</p>
        <p className="text-xs text-muted">{patient.uhid} · Encounter history</p>
      </div>
      <DataTable
        columns={columns}
        rows={list.data?.items}
        rowKey={(e) => e.id}
        loading={list.isLoading || list.isFetching}
        error={list.isError ? (list.error as Error).message : null}
        onRetry={() => void list.refetch()}
        emptyTitle="No encounters yet"
        page={page}
        pageSize={10}
        total={list.data?.total ?? 0}
        onPageChange={setPage}
      />
    </Card>
  );
}

export function ClinicalView() {
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<Patient | null>(null);
  const q = useDebounced(search.trim());
  const results = useList<Patient>('patients', { q, pageSize: 8 }, q.length >= 2);

  return (
    <div>
      <PageHeader
        title="Clinical Records"
        description="Look up a patient to review their encounter history. Access to clinical records is audited."
      />
      <Card>
        <div className="border-b border-line p-4">
          <div className="relative max-w-md">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
            <Input
              aria-label="Find patient"
              placeholder="Find a patient by name, UHID or phone"
              className="pl-9"
              value={search}
              onChange={(e) => { setSearch(e.target.value); setSelected(null); }}
            />
          </div>
        </div>
        {q.length < 2 ? (
          <EmptyState title="Search for a patient" description="Enter at least 2 characters." />
        ) : results.isError ? (
          <ErrorState message={(results.error as Error).message} onRetry={() => void results.refetch()} />
        ) : results.data?.items.length === 0 ? (
          <EmptyState title="No patients match" />
        ) : (
          <ul className="divide-y divide-line">
            {results.data?.items.map((p) => (
              <li key={p.id}>
                <button
                  type="button"
                  onClick={() => setSelected(p)}
                  aria-pressed={selected?.id === p.id}
                  className={`flex w-full items-center justify-between px-5 py-3 text-left text-sm hover:bg-canvas ${selected?.id === p.id ? 'bg-primary-soft' : ''}`}
                >
                  <span className="font-medium">{p.fullName}</span>
                  <code className="text-xs text-muted">{p.uhid}</code>
                </button>
              </li>
            ))}
          </ul>
        )}
      </Card>
      {selected ? <History patient={selected} /> : null}
    </div>
  );
}
