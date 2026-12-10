'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus, Search } from 'lucide-react';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { TenantPicker } from '@/components/pickers';
import { Badge, StatusBadge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, PageHeader } from '@/components/ui/card';
import { DataTable, type Column } from '@/components/ui/data-table';
import { Field, Input, Select } from '@/components/ui/form';
import { ConfirmDialog, Modal } from '@/components/ui/modal';
import { EmptyState } from '@/components/ui/states';
import { useToast } from '@/components/ui/toast';
import { ApiError, apiRequest } from '@/lib/client-api';
import { formatDateTime, ROLE_LABELS } from '@/lib/format';
import { PractitionerForm } from '@/features/emr/practitioner-form';
import { useDebounced, useList } from '@/lib/hooks';
import { ROLES, type Facility, type StaffUser } from '@/lib/types';

const schema = z.object({
  fullName: z.string().trim().min(2, 'Enter the full name').max(120),
  email: z.string().trim().email('Enter a valid email address'),
  password: z
    .string()
    .min(12, 'Use at least 12 characters')
    .regex(/[a-z]/, 'Include a lower-case letter')
    .regex(/[A-Z]/, 'Include an upper-case letter')
    .regex(/\d/, 'Include a digit'),
  role: z.string().min(1, 'Select a role'),
  facilityIds: z.array(z.string()),
});
type FormValues = z.infer<typeof schema>;

function AddUserForm({ tenantId, roles, onDone }: { tenantId?: string; roles: readonly string[]; onDone: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const facilities = useList<Facility>('facilities', { pageSize: 100, tenantId });
  const { register, handleSubmit, setError, formState: { errors } } = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: { facilityIds: [], role: roles.length === 1 ? roles[0] : '' },
  });
  const create = useMutation({
    mutationFn: (v: FormValues) => apiRequest('users', { method: 'POST', body: { ...v, tenantId } }),
    onSuccess: () => {
      toast.success('User created');
      void qc.invalidateQueries({ queryKey: ['list', 'users'] });
      void qc.invalidateQueries({ queryKey: ['dashboard'] });
      onDone();
    },
    onError: (e: unknown) => {
      const err = e as ApiError;
      if (err.status === 409) setError('email', { message: 'A user with this email already exists' });
      else toast.error(err.message);
    },
  });

  return (
    <form onSubmit={handleSubmit((v) => create.mutate(v))} className="space-y-4" noValidate>
      <Field label="Full name" htmlFor="fullName" error={errors.fullName?.message}>
        <Input id="fullName" aria-invalid={!!errors.fullName} {...register('fullName')} />
      </Field>
      <Field label="Email" htmlFor="email" error={errors.email?.message}>
        <Input id="email" type="email" aria-invalid={!!errors.email} {...register('email')} />
      </Field>
      <Field label="Temporary password" htmlFor="password" error={errors.password?.message} hint="At least 12 characters with upper-case, lower-case and a digit.">
        <Input id="password" type="password" autoComplete="new-password" aria-invalid={!!errors.password} {...register('password')} />
      </Field>
      <Field label="Role" htmlFor="role" error={errors.role?.message}>
        <Select id="role" aria-invalid={!!errors.role} {...register('role')}>
          <option value="">Select a role</option>
          {roles.map((r) => (
            <option key={r} value={r}>
              {ROLE_LABELS[r] ?? r}
            </option>
          ))}
        </Select>
      </Field>
      <fieldset>
        <legend className="mb-1 text-xs font-medium text-muted">Facility assignment</legend>
        <div className="max-h-40 space-y-1 overflow-y-auto rounded-lg border border-line p-2">
          {facilities.data?.items.length === 0 ? <p className="p-1 text-sm text-muted">No facilities yet.</p> : null}
          {facilities.data?.items.map((f) => (
            <label key={f.id} className="flex items-center gap-2 rounded px-1 py-1 text-sm hover:bg-canvas">
              <input type="checkbox" value={f.id} {...register('facilityIds')} />
              {f.name}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="flex justify-end gap-2 pt-2">
        <Button variant="secondary" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" loading={create.isPending}>
          Create user
        </Button>
      </div>
    </form>
  );
}

export function UsersView({ isPlatform, canManage }: { isPlatform: boolean; canManage: boolean }) {
  const [doctor, setDoctor] = useState<StaffUser | null>(null);
  const toast = useToast();
  const qc = useQueryClient();
  const [tenantId, setTenantId] = useState('');
  const [search, setSearch] = useState('');
  const [role, setRole] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [adding, setAdding] = useState(false);
  const [target, setTarget] = useState<StaffUser | null>(null);
  const q = useDebounced(search);

  const ready = !isPlatform || !!tenantId;
  const list = useList<StaffUser>(
    'users',
    { tenantId: isPlatform ? tenantId : undefined, q: q || undefined, role: role || undefined, isActive: status || undefined, page, pageSize: 10 },
    ready,
  );
  const toggle = useMutation({
    mutationFn: (u: StaffUser) => apiRequest(`users/${u.id}`, { method: 'PATCH', body: { isActive: !u.isActive } }),
    onSuccess: () => {
      toast.success('User updated');
      setTarget(null);
      void qc.invalidateQueries({ queryKey: ['list', 'users'] });
    },
    onError: (e: unknown) => toast.error((e as Error).message),
  });

  // Mirrors the server rule: platform admins can only create hospital admins.
  const assignable = isPlatform ? (['HOSPITAL_ADMIN'] as const) : ROLES;

  const columns: Column<StaffUser>[] = [
    {
      key: 'name',
      header: 'Name',
      cell: (u) => (
        <div>
          <p className="font-medium">{u.fullName}</p>
          <p className="text-xs text-muted">{u.email}</p>
        </div>
      ),
    },
    {
      key: 'role',
      header: 'Role',
      cell: (u) => (
        <div className="flex flex-wrap gap-1">
          {u.roles.map((r) => (
            <Badge key={r} tone="info">
              {ROLE_LABELS[r] ?? r}
            </Badge>
          ))}
        </div>
      ),
    },
    { key: 'facilities', header: 'Facilities', cell: (u) => u.facilities.length },
    { key: 'status', header: 'Status', cell: (u) => <StatusBadge status={u.isActive ? 'ACTIVE' : 'INACTIVE'} /> },
    { key: 'login', header: 'Last sign-in', cell: (u) => (u.lastLoginAt ? formatDateTime(u.lastLoginAt) : <span className="text-muted">Never</span>) },
    ...(canManage
      ? [
          {
            key: 'actions',
            header: 'Actions',
            className: 'text-right',
            cell: (u: StaffUser) => (
              <span className="inline-flex gap-1">
                {u.roles.includes('DOCTOR') ? (
                  <Button variant="ghost" size="sm" onClick={() => setDoctor(u)}>Professional details</Button>
                ) : null}
                <Button variant="ghost" size="sm" onClick={() => setTarget(u)}>
                  {u.isActive ? 'Deactivate' : 'Activate'}
                </Button>
              </span>
            ),
          },
        ]
      : []),
  ];

  return (
    <div>
      <PageHeader
        title="Users & Staff"
        description="Manage staff accounts, roles and facility access."
        actions={
          canManage ? (
            <Button disabled={!ready} onClick={() => setAdding(true)}>
              <Plus className="h-4 w-4" aria-hidden /> Add user
            </Button>
          ) : undefined
        }
      />
      <Card>
        <div className="flex flex-wrap gap-3 border-b border-line p-4">
          {isPlatform ? <TenantPicker value={tenantId} onChange={(id) => { setTenantId(id); setPage(1); }} /> : null}
          <div className="relative min-w-52 flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
            <Input
              aria-label="Search users"
              placeholder="Search by name or email"
              className="pl-9"
              value={search}
              onChange={(e) => { setSearch(e.target.value); setPage(1); }}
            />
          </div>
          <Select aria-label="Role" value={role} onChange={(e) => { setRole(e.target.value); setPage(1); }} className="w-44">
            <option value="">All roles</option>
            {ROLES.map((r) => (
              <option key={r} value={r}>
                {ROLE_LABELS[r]}
              </option>
            ))}
          </Select>
          <Select aria-label="Account status" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} className="w-40">
            <option value="">All statuses</option>
            <option value="true">Active</option>
            <option value="false">Inactive</option>
          </Select>
        </div>
        {!ready ? (
          <EmptyState title="Select a hospital" description="Choose a hospital above to see its staff." />
        ) : (
          <DataTable
            columns={columns}
            rows={list.data?.items}
            rowKey={(u) => u.id}
            loading={list.isLoading || list.isFetching}
            error={list.isError ? (list.error as Error).message : null}
            onRetry={() => void list.refetch()}
            emptyTitle="No users found"
            emptyDescription={q || role || status ? 'Try changing your search or filters.' : 'Add the first user to get started.'}
            page={page}
            pageSize={10}
            total={list.data?.total ?? 0}
            onPageChange={setPage}
          />
        )}
      </Card>

      <Modal open={!!doctor} onClose={() => setDoctor(null)} title={doctor ? `Professional details: ${doctor.fullName}` : 'Professional details'}>
        {doctor ? <PractitionerForm userId={doctor.id} onDone={() => setDoctor(null)} /> : null}
      </Modal>
      <Modal open={adding} onClose={() => setAdding(false)} title="Add user">
        <AddUserForm tenantId={isPlatform ? tenantId : undefined} roles={assignable} onDone={() => setAdding(false)} />
      </Modal>
      <ConfirmDialog
        open={!!target}
        title={target?.isActive ? 'Deactivate user?' : 'Activate user?'}
        message={
          target?.isActive
            ? `${target?.fullName} will be signed out and unable to sign in.`
            : `${target?.fullName} will be able to sign in again.`
        }
        confirmLabel={target?.isActive ? 'Deactivate' : 'Activate'}
        danger={target?.isActive}
        loading={toggle.isPending}
        onConfirm={() => target && toggle.mutate(target)}
        onClose={() => setTarget(null)}
      />
    </div>
  );
}
