'use client';

import { useState } from 'react';
import { StatusBadge, Badge } from '@/components/ui/badge';
import { Card, PageHeader } from '@/components/ui/card';
import { DataTable, type Column } from '@/components/ui/data-table';
import { Select } from '@/components/ui/form';
import { EmptyState } from '@/components/ui/states';
import { formatDateTime, formatMoney } from '@/lib/format';
import { useFacilityOptions, useList, type FacilityOption } from '@/lib/hooks';
import type { Invoice, LabOrder, LowStockItem, Prescription } from '@/lib/types';

interface Scope {
  /** Facilities assigned to the signed-in user. */
  facilities: FacilityOption[];
  canListFacilities: boolean;
}

/** These modules are facility-scoped on the API, so a facility must be chosen; default to the first one. */
function useFacility(scope: Scope) {
  const items = useFacilityOptions(scope.facilities, scope.canListFacilities);
  const [chosen, setChosen] = useState('');
  const facilityId = chosen || items[0]?.id || '';
  return { facilityId, setChosen, items, loading: false };
}

function FacilitySelect({ f }: { f: ReturnType<typeof useFacility> }) {
  return (
    <Select aria-label="Facility" value={f.facilityId} onChange={(e) => f.setChosen(e.target.value)} className="w-full sm:w-56">
      {f.items.map((x) => (
        <option key={x.id} value={x.id}>
          {x.name}
        </option>
      ))}
    </Select>
  );
}

const STAGES = [
  ['ORDERED', 'To collect'],
  ['SAMPLE_COLLECTED', 'Collected'],
  ['IN_PROCESS', 'Processing'],
  ['RESULT_ENTERED', 'To approve'],
  ['APPROVED', 'Approved'],
] as const;

export function LaboratoryView(scope: Scope) {
  const f = useFacility(scope);
  const [status, setStatus] = useState<string>('ORDERED');
  const [page, setPage] = useState(1);
  const list = useList<LabOrder>('lab-orders', { facilityId: f.facilityId, status, page, pageSize: 10 }, !!f.facilityId);

  const columns: Column<LabOrder>[] = [
    { key: 'test', header: 'Test', cell: (o) => <span className="font-medium">{o.testName}</span> },
    {
      key: 'patient',
      header: 'Patient',
      cell: (o) => (
        <div>
          <p>{o.encounter.patient.fullName}</p>
          <p className="text-xs text-muted">{o.encounter.patient.uhid}</p>
        </div>
      ),
    },
    { key: 'priority', header: 'Priority', cell: (o) => <Badge tone={o.priority === 'ROUTINE' ? 'neutral' : 'danger'}>{o.priority}</Badge> },
    { key: 'status', header: 'Status', cell: (o) => <StatusBadge status={o.status} /> },
    { key: 'ordered', header: 'Ordered', cell: (o) => formatDateTime(o.createdAt) },
  ];

  return (
    <div>
      <PageHeader title="Laboratory" description="Laboratory orders by stage. Result entry and approval happen in the clinical app." />
      <Card>
        <div className="flex flex-wrap gap-3 border-b border-line p-4">
          <FacilitySelect f={f} />
          <Select aria-label="Stage" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} className="w-48">
            {STAGES.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </Select>
        </div>
        {!f.facilityId && !f.loading ? (
          <EmptyState title="No facility available" description="Create a facility first." />
        ) : (
          <DataTable
            columns={columns}
            rows={list.data?.items}
            rowKey={(o) => o.id}
            loading={list.isLoading || list.isFetching}
            error={list.isError ? (list.error as Error).message : null}
            onRetry={() => void list.refetch()}
            emptyTitle="Nothing in this stage"
            page={page}
            pageSize={10}
            total={list.data?.total ?? list.data?.items.length ?? 0}
            onPageChange={setPage}
          />
        )}
      </Card>
    </div>
  );
}

export function PharmacyView({ canStock, ...scope }: Scope & { canStock: boolean }) {
  const f = useFacility(scope);
  const [page, setPage] = useState(1);
  const list = useList<Prescription>('prescriptions', { facilityId: f.facilityId, page, pageSize: 10 }, !!f.facilityId);
  const low = useList<LowStockItem>('pharmacy/low-stock', { facilityId: f.facilityId }, !!f.facilityId && canStock);

  const columns: Column<Prescription>[] = [
    {
      key: 'patient',
      header: 'Patient',
      cell: (r) => (
        <div>
          <p className="font-medium">{r.encounter.patient.fullName}</p>
          <p className="text-xs text-muted">{r.encounter.patient.uhid}</p>
        </div>
      ),
    },
    { key: 'items', header: 'Medicines', cell: (r) => r.items.map((i) => i.medicineName).join(', ') || '—' },
    { key: 'status', header: 'Status', cell: (r) => <StatusBadge status={r.status} /> },
    { key: 'created', header: 'Prescribed', cell: (r) => formatDateTime(r.createdAt) },
  ];

  return (
    <div>
      <PageHeader title="Pharmacy" description="Prescription queue and stock alerts." />
      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <div className="border-b border-line p-4">
            <FacilitySelect f={f} />
          </div>
          <DataTable
            columns={columns}
            rows={list.data?.items}
            rowKey={(r) => r.id}
            loading={list.isLoading || list.isFetching}
            error={list.isError ? (list.error as Error).message : null}
            onRetry={() => void list.refetch()}
            emptyTitle="No prescriptions"
            page={page}
            pageSize={10}
            total={list.data?.total ?? list.data?.items.length ?? 0}
            onPageChange={setPage}
          />
        </Card>
        <Card>
          <div className="border-b border-line p-4 text-sm font-semibold">Low stock</div>
          {!canStock ? (
            <EmptyState title="Not permitted" description="Stock levels are visible to inventory staff." />
          ) : low.data?.items.length === 0 ? (
            <EmptyState title="Stock levels are fine" />
          ) : (
            <ul className="divide-y divide-line">
              {low.data?.items.slice(0, 10).map((i) => (
                <li key={i.id} className="flex items-center justify-between px-5 py-3 text-sm">
                  <span>
                    {i.name} <span className="text-muted">{i.strength}</span>
                  </span>
                  <Badge tone="warning">
                    {i.onHand} / {i.reorderLevel}
                  </Badge>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}

const INVOICE_STATUSES = [
  ['ISSUED', 'Issued'],
  ['PARTIALLY_PAID', 'Partially paid'],
  ['PAID', 'Paid'],
  ['DRAFT', 'Draft'],
] as const;

export function BillingView(scope: Scope) {
  const f = useFacility(scope);
  const [status, setStatus] = useState<string>('ISSUED');
  const [page, setPage] = useState(1);
  const list = useList<Invoice>('invoices', { facilityId: f.facilityId, status, page, pageSize: 10 }, !!f.facilityId);

  const columns: Column<Invoice>[] = [
    { key: 'number', header: 'Invoice', cell: (i) => <span className="font-medium">{i.number ?? 'Draft'}</span> },
    { key: 'total', header: 'Amount', cell: (i) => formatMoney(i.total) },
    { key: 'balance', header: 'Balance due', cell: (i) => formatMoney(i.balance) },
    { key: 'status', header: 'Status', cell: (i) => <StatusBadge status={i.status} /> },
    { key: 'date', header: 'Created', cell: (i) => formatDateTime(i.createdAt) },
  ];

  return (
    <div>
      <PageHeader title="Billing & Finance" description="Invoices and payment status. Amounts are computed by the server." />
      <Card>
        <div className="flex flex-wrap gap-3 border-b border-line p-4">
          <FacilitySelect f={f} />
          <Select aria-label="Invoice status" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} className="w-48">
            {INVOICE_STATUSES.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </Select>
        </div>
        <DataTable
          columns={columns}
          rows={list.data?.items}
          rowKey={(i) => i.id}
          loading={list.isLoading || list.isFetching}
          error={list.isError ? (list.error as Error).message : null}
          onRetry={() => void list.refetch()}
          emptyTitle="No invoices here"
          page={page}
          pageSize={10}
          total={list.data?.total ?? list.data?.items.length ?? 0}
          onPageChange={setPage}
        />
      </Card>
    </div>
  );
}
