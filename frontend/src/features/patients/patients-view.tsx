'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus, Search } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { Button } from '@/components/ui/button';
import { Card, PageHeader } from '@/components/ui/card';
import { DataTable, type Column } from '@/components/ui/data-table';
import { Field, Input, Select } from '@/components/ui/form';
import { Modal } from '@/components/ui/modal';
import { useToast } from '@/components/ui/toast';
import { PatientAbhaPanel } from '@/features/abha/patient-abha';
import { ApiError, apiRequest } from '@/lib/client-api';
import { formatDate } from '@/lib/format';
import { useDebounced, useList } from '@/lib/hooks';
import type { Patient } from '@/lib/types';

const GENDERS = [
  ['MALE', 'Male'],
  ['FEMALE', 'Female'],
  ['OTHER', 'Other'],
  ['UNDISCLOSED', 'Prefer not to say'],
] as const;

const schema = z.object({
  fullName: z.string().trim().min(2, 'Enter the full name').max(120),
  dateOfBirth: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter a valid date of birth'),
  gender: z.enum(['MALE', 'FEMALE', 'OTHER', 'UNDISCLOSED'], { message: 'Select a gender' }),
  phone: z.string().trim().regex(/^\+?[0-9]{7,15}$/, 'Enter 7-15 digits, optionally starting with +'),
  email: z.union([z.literal(''), z.string().trim().email('Enter a valid email address')]),
  address: z.string().trim().max(500).optional(),
});
type FormValues = z.infer<typeof schema>;

function ageFrom(dob: string): string {
  const d = new Date(dob);
  const now = new Date();
  let years = now.getFullYear() - d.getFullYear();
  if (now < new Date(now.getFullYear(), d.getMonth(), d.getDate())) years -= 1;
  return `${Math.max(0, years)} yrs`;
}

function RegisterForm({ onDone }: { onDone: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [duplicate, setDuplicate] = useState<string | null>(null);
  const { register, handleSubmit, getValues, formState: { errors } } = useForm<FormValues>({ resolver: zodResolver(schema) });
  const create = useMutation({
    mutationFn: (v: FormValues & { confirmDuplicate?: boolean }) =>
      apiRequest('patients', { method: 'POST', body: { ...v, email: v.email || undefined, address: v.address || undefined } }),
    onSuccess: () => {
      toast.success('Patient registered');
      void qc.invalidateQueries({ queryKey: ['list', 'patients'] });
      void qc.invalidateQueries({ queryKey: ['dashboard'] });
      onDone();
    },
    onError: (e: unknown) => {
      const err = e as ApiError;
      if (err.status === 409 && err.code === 'POSSIBLE_DUPLICATE') setDuplicate(err.message);
      else toast.error(err.message);
    },
  });

  return (
    <form onSubmit={handleSubmit((v) => create.mutate(v))} className="space-y-4" noValidate>
      {duplicate ? (
        <div role="alert" className="rounded-lg border border-warning bg-warning-soft p-3 text-sm">
          <p className="font-medium">Possible duplicate patient</p>
          <p className="mt-1 text-muted">{duplicate}</p>
          <Button
            size="sm"
            variant="secondary"
            className="mt-2"
            loading={create.isPending}
            onClick={() => create.mutate({ ...getValues(), confirmDuplicate: true })}
          >
            This is a different patient, register anyway
          </Button>
        </div>
      ) : null}
      <Field label="Full name" htmlFor="fullName" error={errors.fullName?.message}>
        <Input id="fullName" aria-invalid={!!errors.fullName} {...register('fullName')} />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Date of birth" htmlFor="dob" error={errors.dateOfBirth?.message}>
          <Input id="dob" type="date" aria-invalid={!!errors.dateOfBirth} {...register('dateOfBirth')} />
        </Field>
        <Field label="Gender" htmlFor="gender" error={errors.gender?.message}>
          <Select id="gender" aria-invalid={!!errors.gender} {...register('gender')}>
            <option value="">Select</option>
            {GENDERS.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <Field label="Mobile number" htmlFor="phone" error={errors.phone?.message} hint="Digits only, e.g. +919800000000">
        <Input id="phone" inputMode="tel" aria-invalid={!!errors.phone} {...register('phone')} />
      </Field>
      <Field label="Email (optional)" htmlFor="email" error={errors.email?.message}>
        <Input id="email" type="email" aria-invalid={!!errors.email} {...register('email')} />
      </Field>
      <Field label="Address (optional)" htmlFor="address" error={errors.address?.message}>
        <Input id="address" {...register('address')} />
      </Field>
      <div className="flex justify-end gap-2 pt-2">
        <Button variant="secondary" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" loading={create.isPending}>
          Register patient
        </Button>
      </div>
    </form>
  );
}

export function PatientsView({ canRegister, initialQuery = '', canReadAbha = false, canManageAbha = false }: {
  canRegister: boolean;
  initialQuery?: string;
  canReadAbha?: boolean;
  canManageAbha?: boolean;
}) {
  const [abhaFor, setAbhaFor] = useState<Patient | null>(null);
  const [search, setSearch] = useState(initialQuery);
  const [page, setPage] = useState(1);
  const [adding, setAdding] = useState(false);
  const q = useDebounced(search.trim());
  // The API rejects one-character searches; wait until there is something meaningful to look up.
  const effective = q.length >= 2 ? q : undefined;

  const list = useList<Patient>('patients', { q: effective, page, pageSize: 10 });

  const columns: Column<Patient>[] = [
    { key: 'uhid', header: 'UHID', cell: (p) => <code className="text-xs">{p.uhid}</code> },
    { key: 'name', header: 'Name', cell: (p) => <span className="font-medium">{p.fullName}</span> },
    { key: 'age', header: 'Age / Gender', cell: (p) => `${ageFrom(p.dateOfBirth)} / ${p.gender.charAt(0)}${p.gender.slice(1).toLowerCase()}` },
    { key: 'registered', header: 'Registered', cell: (p) => formatDate(p.createdAt) },
    ...(canReadAbha
      ? [{ key: 'abha', header: 'ABHA', cell: (p: Patient) => <Button size="sm" variant="secondary" onClick={() => setAbhaFor(p)}>View</Button> }]
      : []),
  ];

  return (
    <div>
      <PageHeader
        title="Patients"
        description="View and manage patient records."
        actions={
          canRegister ? (
            <>
              {canManageAbha ? (
                <Link href="/abha" className="text-sm font-semibold text-primary underline">
                  Register with ABHA
                </Link>
              ) : null}
              <Button onClick={() => setAdding(true)}>
                <Plus className="h-4 w-4" aria-hidden /> Register patient
              </Button>
            </>
          ) : undefined
        }
      />
      <Card>
        <div className="border-b border-line p-4">
          <div className="relative max-w-md">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
            <Input
              aria-label="Search patients"
              placeholder="Search by name, UHID or phone"
              className="pl-9"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
            />
          </div>
          {search.trim().length === 1 ? <p className="mt-2 text-xs text-muted">Type at least 2 characters to search.</p> : null}
        </div>
        <DataTable
          columns={columns}
          rows={list.data?.items}
          rowKey={(p) => p.id}
          loading={list.isLoading || list.isFetching}
          error={list.isError ? (list.error as Error).message : null}
          onRetry={() => void list.refetch()}
          emptyTitle="No patients found"
          emptyDescription={effective ? 'Check the spelling or try the UHID or phone number.' : 'Registered patients will appear here.'}
          page={page}
          pageSize={10}
          total={list.data?.total ?? 0}
          onPageChange={setPage}
        />
      </Card>
      <Modal open={!!abhaFor} onClose={() => setAbhaFor(null)} title={abhaFor ? `ABHA: ${abhaFor.fullName}` : 'ABHA'}>
        {abhaFor ? <PatientAbhaPanel patientId={abhaFor.id} uhid={abhaFor.uhid} canManage={canManageAbha} /> : null}
      </Modal>
      <Modal open={adding} onClose={() => setAdding(false)} title="Register patient">
        <RegisterForm onDone={() => setAdding(false)} />
      </Modal>
    </div>
  );
}
