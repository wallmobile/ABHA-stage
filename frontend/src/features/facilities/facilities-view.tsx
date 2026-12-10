'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus, Search } from 'lucide-react';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { TenantPicker } from '@/components/pickers';
import { StatusBadge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, PageHeader } from '@/components/ui/card';
import { DataTable, type Column } from '@/components/ui/data-table';
import { EmptyState } from '@/components/ui/states';
import { Field, Input, Select } from '@/components/ui/form';
import { ConfirmDialog, Modal } from '@/components/ui/modal';
import { useToast } from '@/components/ui/toast';
import { DepartmentsPanel } from '@/features/facilities/departments-panel';
import { ApiError, apiRequest } from '@/lib/client-api';
import { formatDate } from '@/lib/format';
import { useDebounced, useList } from '@/lib/hooks';
import type { Facility } from '@/lib/types';

const schema = z.object({
  name: z.string().trim().min(2, 'Enter the facility name').max(160),
  code: z.string().trim().regex(/^[A-Z0-9-]{2,20}$/, 'Upper-case letters, digits and hyphens (2-20 characters)'),
  address: z.string().trim().max(500).optional(),
});
type FormValues = z.infer<typeof schema>;

function FacilityForm({ tenantId, facility, onDone }: { tenantId?: string; facility?: Facility; onDone: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const { register, handleSubmit, setError, formState: { errors } } = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: { name: facility?.name ?? '', code: facility?.code ?? '', address: facility?.address ?? '' },
  });
  const save = useMutation({
    mutationFn: (v: FormValues) =>
      facility
        ? apiRequest(`facilities/${facility.id}`, { method: 'PATCH', body: { name: v.name, address: v.address ?? '' } })
        : apiRequest('facilities', { method: 'POST', body: { ...v, address: v.address || undefined, tenantId } }),
    onSuccess: () => {
      toast.success(facility ? 'Facility updated' : 'Facility created');
      void qc.invalidateQueries({ queryKey: ['list', 'facilities'] });
      void qc.invalidateQueries({ queryKey: ['dashboard'] });
      onDone();
    },
    onError: (e: unknown) => {
      const err = e as ApiError;
      if (err.status === 409) setError('code', { message: 'This facility code is already used in the hospital' });
      else toast.error(err.message);
    },
  });

  return (
    <form onSubmit={handleSubmit((v) => save.mutate(v))} className="space-y-4" noValidate>
      <Field label="Facility name" htmlFor="name" error={errors.name?.message}>
        <Input id="name" aria-invalid={!!errors.name} {...register('name')} />
      </Field>
      <Field label="Facility code" htmlFor="code" error={errors.code?.message} hint={facility ? 'The code cannot be changed.' : 'For example MAIN or OPD-2.'}>
        <Input id="code" disabled={!!facility} aria-invalid={!!errors.code} {...register('code')} />
      </Field>
      <Field label="Address (optional)" htmlFor="address" error={errors.address?.message}>
        <Input id="address" {...register('address')} />
      </Field>
      <div className="flex justify-end gap-2 pt-2">
        <Button variant="secondary" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" loading={save.isPending}>
          {facility ? 'Save changes' : 'Create facility'}
        </Button>
      </div>
    </form>
  );
}

export function FacilitiesView({ isPlatform, canManage }: { isPlatform: boolean; canManage: boolean }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [tenantId, setTenantId] = useState('');
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<Facility | 'new' | null>(null);
  const [toggling, setToggling] = useState<Facility | null>(null);
  const [depts, setDepts] = useState<Facility | null>(null);
  const q = useDebounced(search);

  const ready = !isPlatform || !!tenantId;
  const list = useList<Facility>(
    'facilities',
    { tenantId: isPlatform ? tenantId : undefined, q: q || undefined, isActive: status || undefined, page, pageSize: 10 },
    ready,
  );
  const toggle = useMutation({
    mutationFn: (f: Facility) => apiRequest(`facilities/${f.id}`, { method: 'PATCH', body: { isActive: !f.isActive } }),
    onSuccess: () => {
      toast.success('Facility updated');
      setToggling(null);
      void qc.invalidateQueries({ queryKey: ['list', 'facilities'] });
      void qc.invalidateQueries({ queryKey: ['dashboard'] });
    },
    onError: (e: unknown) => toast.error((e as Error).message),
  });

  const columns: Column<Facility>[] = [
    { key: 'name', header: 'Facility', cell: (f) => <span className="font-medium">{f.name}</span> },
    { key: 'code', header: 'Code', cell: (f) => <code className="text-xs">{f.code}</code> },
    { key: 'address', header: 'Address', cell: (f) => f.address ?? <span className="text-muted">—</span> },
    { key: 'status', header: 'Status', cell: (f) => <StatusBadge status={f.isActive ? 'ACTIVE' : 'INACTIVE'} /> },
    { key: 'created', header: 'Created', cell: (f) => formatDate(f.createdAt) },
    ...(canManage
      ? [
          {
            key: 'actions',
            header: 'Actions',
            className: 'text-right',
            cell: (f: Facility) => (
              <div className="flex justify-end gap-2">
                <Button variant="secondary" size="sm" onClick={() => setEditing(f)}>
                  Edit
                </Button>
                {!isPlatform && f.isActive ? (
                  <Button variant="secondary" size="sm" onClick={() => setDepts(f)}>
                    Departments
                  </Button>
                ) : null}
                <Button variant="ghost" size="sm" onClick={() => setToggling(f)}>
                  {f.isActive ? 'Deactivate' : 'Activate'}
                </Button>
              </div>
            ),
          },
        ]
      : []),
  ];

  return (
    <div>
      <PageHeader
        title="Facilities"
        description="Campuses, clinics and departments that belong to a hospital."
        actions={
          canManage ? (
            <Button disabled={!ready} onClick={() => setEditing('new')}>
              <Plus className="h-4 w-4" aria-hidden /> Add facility
            </Button>
          ) : undefined
        }
      />
      <Card>
        <div className="flex flex-wrap gap-3 border-b border-line p-4">
          {isPlatform ? (
            <TenantPicker
              value={tenantId}
              onChange={(id) => {
                setTenantId(id);
                setPage(1);
              }}
            />
          ) : null}
          <div className="relative min-w-52 flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
            <Input
              aria-label="Search facilities"
              placeholder="Search by name or code"
              className="pl-9"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
            />
          </div>
          <Select aria-label="Status" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} className="w-44">
            <option value="">All statuses</option>
            <option value="true">Active</option>
            <option value="false">Inactive</option>
          </Select>
        </div>
        {!ready ? (
          <EmptyState title="Select a hospital" description="Choose a hospital above to see its facilities." />
        ) : (
          <DataTable
            columns={columns}
            rows={list.data?.items}
            rowKey={(f) => f.id}
            loading={list.isLoading || list.isFetching}
            error={list.isError ? (list.error as Error).message : null}
            onRetry={() => void list.refetch()}
            emptyTitle="No facilities found"
            emptyDescription={q || status ? 'Try changing your search or filter.' : 'Add a facility to get started.'}
            page={page}
            pageSize={10}
            total={list.data?.total ?? 0}
            onPageChange={setPage}
          />
        )}
      </Card>

      <Modal open={!!editing} onClose={() => setEditing(null)} title={editing === 'new' ? 'Add facility' : 'Edit facility'}>
        {editing ? (
          <FacilityForm
            tenantId={isPlatform ? tenantId : undefined}
            facility={editing === 'new' ? undefined : editing}
            onDone={() => setEditing(null)}
          />
        ) : null}
      </Modal>
      <Modal open={!!depts} onClose={() => setDepts(null)} title={depts ? `Departments · ${depts.name}` : ''}>
        {depts ? <DepartmentsPanel facilityId={depts.id} /> : null}
      </Modal>
      <ConfirmDialog
        open={!!toggling}
        title={toggling?.isActive ? 'Deactivate facility?' : 'Activate facility?'}
        message={
          toggling?.isActive
            ? `${toggling?.name} will no longer be available for new appointments or registrations.`
            : `${toggling?.name} will become available again.`
        }
        confirmLabel={toggling?.isActive ? 'Deactivate' : 'Activate'}
        danger={toggling?.isActive}
        loading={toggle.isPending}
        onConfirm={() => toggling && toggle.mutate(toggling)}
        onClose={() => setToggling(null)}
      />
    </div>
  );
}
