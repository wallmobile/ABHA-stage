'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus, Search } from 'lucide-react';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { StatusBadge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, PageHeader } from '@/components/ui/card';
import { DataTable, type Column } from '@/components/ui/data-table';
import { Field, Input, Select } from '@/components/ui/form';
import { ConfirmDialog, Modal } from '@/components/ui/modal';
import { useToast } from '@/components/ui/toast';
import { ApiError, apiRequest } from '@/lib/client-api';
import { formatDate, HOSPITAL_TYPE_LABELS, hospitalTypeLabel } from '@/lib/format';
import { useDebounced, useList } from '@/lib/hooks';
import type { Tenant } from '@/lib/types';

const optional = (s: z.ZodString) => z.union([z.literal(''), s]);

const profileShape = {
  type: z.union([z.literal(''), z.enum(['CLINIC', 'HOSPITAL', 'NURSING_HOME', 'DIAGNOSTIC'])]),
  registrationNumber: z.string().trim().max(60),
  email: optional(z.string().trim().email('Enter a valid email address')),
  phone: optional(z.string().trim().regex(/^\+?[0-9]{7,15}$/, 'Enter 7-15 digits, optionally starting with +')),
  address: z.string().trim().max(500),
  city: z.string().trim().max(80),
  state: z.string().trim().max(80),
  pincode: optional(z.string().trim().regex(/^[1-9][0-9]{5}$/, 'Enter a 6-digit PIN code')),
};

const createSchema = z.object({
  name: z.string().trim().min(2, 'Enter the hospital name').max(160),
  code: z.string().trim().regex(/^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/, 'Lowercase letters, digits and hyphens (3-40 characters)'),
  ...profileShape,
  adminName: z.string().trim().min(2, 'Enter the administrator name'),
  adminEmail: z.string().trim().email('Enter a valid email address'),
  adminPassword: z
    .string()
    .min(12, 'Use at least 12 characters')
    .regex(/[a-z]/, 'Include a lower-case letter')
    .regex(/[A-Z]/, 'Include an upper-case letter')
    .regex(/\d/, 'Include a digit'),
});
const editSchema = z.object({ name: z.string().trim().min(2, 'Enter the hospital name').max(160), ...profileShape });
type CreateValues = z.infer<typeof createSchema>;
type EditValues = z.infer<typeof editSchema>;

/** Sends only non-empty strings on create; on update a blank string tells the API to clear the value. */
const profileBody = (v: EditValues, clearBlanks: boolean) => {
  const out: Record<string, string> = {};
  for (const k of ['type', 'registrationNumber', 'email', 'phone', 'address', 'city', 'state', 'pincode'] as const) {
    if (v[k] !== '' || clearBlanks) out[k] = v[k];
  }
  return out;
};

function ProfileFields({
  register,
  errors,
}: {
  register: ReturnType<typeof useForm<EditValues>>['register'];
  errors: ReturnType<typeof useForm<EditValues>>['formState']['errors'];
}) {
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Hospital type" htmlFor="type" error={errors.type?.message}>
          <Select id="type" {...register('type')}>
            <option value="">Not specified</option>
            {Object.entries(HOSPITAL_TYPE_LABELS).map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Registration number (optional)" htmlFor="registrationNumber" error={errors.registrationNumber?.message}>
          <Input id="registrationNumber" {...register('registrationNumber')} />
        </Field>
        <Field label="Email (optional)" htmlFor="email" error={errors.email?.message}>
          <Input id="email" type="email" aria-invalid={!!errors.email} {...register('email')} />
        </Field>
        <Field label="Phone (optional)" htmlFor="phone" error={errors.phone?.message}>
          <Input id="phone" inputMode="tel" aria-invalid={!!errors.phone} {...register('phone')} />
        </Field>
      </div>
      <Field label="Address (optional)" htmlFor="address" error={errors.address?.message}>
        <Input id="address" {...register('address')} />
      </Field>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="City" htmlFor="city" error={errors.city?.message}>
          <Input id="city" {...register('city')} />
        </Field>
        <Field label="State" htmlFor="state" error={errors.state?.message}>
          <Input id="state" {...register('state')} />
        </Field>
        <Field label="PIN code" htmlFor="pincode" error={errors.pincode?.message}>
          <Input id="pincode" inputMode="numeric" maxLength={6} aria-invalid={!!errors.pincode} {...register('pincode')} />
        </Field>
      </div>
    </>
  );
}

function useSaveHandlers(onDone: () => void, success: string, setCodeError?: (m: string) => void, setRegError?: (m: string) => void) {
  const toast = useToast();
  const qc = useQueryClient();
  return {
    onSuccess: () => {
      toast.success(success);
      void qc.invalidateQueries({ queryKey: ['list', 'tenants'] });
      void qc.invalidateQueries({ queryKey: ['dashboard'] });
      onDone();
    },
    onError: (e: unknown) => {
      const err = e as ApiError;
      if (err.status === 409 && /registration/i.test(err.message)) setRegError?.('This registration number is already in use');
      else if (err.status === 409) setCodeError?.('This hospital code is already in use');
      else toast.error(err.message);
    },
  };
}

function AddHospitalForm({ onDone }: { onDone: () => void }) {
  const { register, handleSubmit, setError, formState: { errors } } = useForm<CreateValues>({
    resolver: zodResolver(createSchema),
    defaultValues: { type: '', registrationNumber: '', email: '', phone: '', address: '', city: '', state: '', pincode: '' },
  });
  const handlers = useSaveHandlers(
    onDone,
    'Hospital created',
    (m) => setError('code', { message: m }),
    (m) => setError('registrationNumber', { message: m }),
  );
  const create = useMutation({
    mutationFn: (v: CreateValues) =>
      apiRequest('tenants', {
        method: 'POST',
        body: {
          name: v.name,
          code: v.code,
          ...profileBody(v, false),
          admin: { email: v.adminEmail, fullName: v.adminName, password: v.adminPassword },
        },
      }),
    ...handlers,
  });

  return (
    <form onSubmit={handleSubmit((v) => create.mutate(v))} className="space-y-4" noValidate>
      <Field label="Hospital name" htmlFor="name" error={errors.name?.message}>
        <Input id="name" aria-invalid={!!errors.name} {...register('name')} />
      </Field>
      <Field label="Hospital code" htmlFor="code" error={errors.code?.message} hint="Used by staff when signing in. Cannot be changed later.">
        <Input id="code" aria-invalid={!!errors.code} autoCapitalize="none" {...register('code')} />
      </Field>
      <ProfileFields register={register as never} errors={errors as never} />
      <p className="pt-1 text-xs font-semibold uppercase tracking-wide text-muted">Initial administrator</p>
      <Field label="Full name" htmlFor="adminName" error={errors.adminName?.message}>
        <Input id="adminName" aria-invalid={!!errors.adminName} {...register('adminName')} />
      </Field>
      <Field label="Admin email" htmlFor="adminEmail" error={errors.adminEmail?.message}>
        <Input id="adminEmail" type="email" aria-invalid={!!errors.adminEmail} {...register('adminEmail')} />
      </Field>
      <Field label="Temporary password" htmlFor="adminPassword" error={errors.adminPassword?.message} hint="At least 12 characters with upper-case, lower-case and a digit.">
        <Input id="adminPassword" type="password" autoComplete="new-password" aria-invalid={!!errors.adminPassword} {...register('adminPassword')} />
      </Field>
      <div className="flex justify-end gap-2 pt-2">
        <Button variant="secondary" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" loading={create.isPending}>
          Create hospital
        </Button>
      </div>
    </form>
  );
}

function EditHospitalForm({ tenant, onDone }: { tenant: Tenant; onDone: () => void }) {
  const { register, handleSubmit, setError, formState: { errors } } = useForm<EditValues>({
    resolver: zodResolver(editSchema),
    defaultValues: {
      name: tenant.name,
      type: tenant.type ?? '',
      registrationNumber: tenant.registrationNumber ?? '',
      email: tenant.email ?? '',
      phone: tenant.phone ?? '',
      address: tenant.address ?? '',
      city: tenant.city ?? '',
      state: tenant.state ?? '',
      pincode: tenant.pincode ?? '',
    },
  });
  const handlers = useSaveHandlers(onDone, 'Hospital updated', undefined, (m) => setError('registrationNumber', { message: m }));
  const save = useMutation({
    mutationFn: (v: EditValues) =>
      apiRequest(`tenants/${tenant.id}`, { method: 'PATCH', body: { name: v.name, ...profileBody(v, true) } }),
    ...handlers,
  });

  return (
    <form onSubmit={handleSubmit((v) => save.mutate(v))} className="space-y-4" noValidate>
      <Field label="Hospital name" htmlFor="name" error={errors.name?.message}>
        <Input id="name" aria-invalid={!!errors.name} {...register('name')} />
      </Field>
      <p className="text-xs text-muted">
        Hospital code: <code>{tenant.code}</code> (cannot be changed)
      </p>
      <ProfileFields register={register} errors={errors} />
      <div className="flex justify-end gap-2 pt-2">
        <Button variant="secondary" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" loading={save.isPending}>
          Save changes
        </Button>
      </div>
    </form>
  );
}

export function HospitalsView({ canManage }: { canManage: boolean }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Tenant | null>(null);
  const [target, setTarget] = useState<Tenant | null>(null);
  const q = useDebounced(search);

  const list = useList<Tenant>('tenants', { q: q || undefined, status: status || undefined, page, pageSize: 10 });
  const toggle = useMutation({
    mutationFn: (t: Tenant) =>
      apiRequest(`tenants/${t.id}/status`, { method: 'PATCH', body: { status: t.status === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE' } }),
    onSuccess: (_d, t) => {
      toast.success(t.status === 'ACTIVE' ? 'Hospital suspended' : 'Hospital reactivated');
      setTarget(null);
      void qc.invalidateQueries({ queryKey: ['list', 'tenants'] });
      void qc.invalidateQueries({ queryKey: ['dashboard'] });
    },
    onError: (e: unknown) => toast.error((e as Error).message),
  });

  const columns: Column<Tenant>[] = [
    {
      key: 'name',
      header: 'Hospital',
      cell: (t) => (
        <div>
          <p className="font-medium">{t.name}</p>
          <p className="text-xs text-muted">{t.code}</p>
        </div>
      ),
    },
    { key: 'type', header: 'Type', cell: (t) => (t.type ? hospitalTypeLabel(t.type) : <span className="text-muted">—</span>) },
    {
      key: 'location',
      header: 'Location',
      cell: (t) => (t.city || t.state ? [t.city, t.state].filter(Boolean).join(', ') : <span className="text-muted">—</span>),
    },
    { key: 'status', header: 'Status', cell: (t) => <StatusBadge status={t.status} /> },
    { key: 'created', header: 'Created', cell: (t) => formatDate(t.createdAt) },
    ...(canManage
      ? [
          {
            key: 'actions',
            header: 'Actions',
            className: 'text-right',
            cell: (t: Tenant) => (
              <div className="flex justify-end gap-2">
                <Button variant="secondary" size="sm" onClick={() => setEditing(t)}>
                  Edit
                </Button>
                <Button variant="ghost" size="sm" onClick={() => setTarget(t)}>
                  {t.status === 'ACTIVE' ? 'Suspend' : 'Reactivate'}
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
        title="Hospitals"
        description="Manage all hospitals on the platform."
        actions={
          canManage ? (
            <Button onClick={() => setAdding(true)}>
              <Plus className="h-4 w-4" aria-hidden /> Add hospital
            </Button>
          ) : undefined
        }
      />
      <Card>
        <div className="flex flex-wrap gap-3 border-b border-line p-4">
          <div className="relative min-w-52 flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
            <Input
              aria-label="Search hospitals"
              placeholder="Search by name or code"
              className="pl-9"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
            />
          </div>
          <Select
            aria-label="Status"
            value={status}
            onChange={(e) => {
              setStatus(e.target.value);
              setPage(1);
            }}
            className="w-44"
          >
            <option value="">All statuses</option>
            <option value="ACTIVE">Active</option>
            <option value="SUSPENDED">Suspended</option>
          </Select>
        </div>
        <DataTable
          columns={columns}
          rows={list.data?.items}
          rowKey={(t) => t.id}
          loading={list.isLoading || list.isFetching}
          error={list.isError ? (list.error as Error).message : null}
          onRetry={() => void list.refetch()}
          emptyTitle="No hospitals found"
          emptyDescription={q || status ? 'Try changing your search or filter.' : 'Add the first hospital to get started.'}
          page={page}
          pageSize={10}
          total={list.data?.total ?? 0}
          onPageChange={setPage}
        />
      </Card>

      <Modal open={adding} onClose={() => setAdding(false)} title="Add hospital">
        {adding ? <AddHospitalForm onDone={() => setAdding(false)} /> : null}
      </Modal>
      <Modal open={!!editing} onClose={() => setEditing(null)} title="Edit hospital">
        {editing ? <EditHospitalForm tenant={editing} onDone={() => setEditing(null)} /> : null}
      </Modal>
      <ConfirmDialog
        open={!!target}
        title={target?.status === 'ACTIVE' ? 'Suspend hospital?' : 'Reactivate hospital?'}
        message={
          target?.status === 'ACTIVE'
            ? `${target?.name} will be blocked from signing in and all active sessions are ended.`
            : `${target?.name} staff will be able to sign in again.`
        }
        confirmLabel={target?.status === 'ACTIVE' ? 'Suspend' : 'Reactivate'}
        danger={target?.status === 'ACTIVE'}
        loading={toggle.isPending}
        onConfirm={() => target && toggle.mutate(target)}
        onClose={() => setTarget(null)}
      />
    </div>
  );
}
