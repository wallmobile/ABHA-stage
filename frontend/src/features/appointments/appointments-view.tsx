'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { StatusBadge } from '@/components/ui/badge';
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, PageHeader } from '@/components/ui/card';
import { DataTable, type Column } from '@/components/ui/data-table';
import { Input, Select } from '@/components/ui/form';
import { ConfirmDialog } from '@/components/ui/modal';
import { useToast } from '@/components/ui/toast';
import { apiRequest } from '@/lib/client-api';
import { useFacilityOptions, useList, type FacilityOption } from '@/lib/hooks';
import { BookAppointmentModal } from './book-appointment';
import type { Appointment } from '@/lib/types';

const STATUSES = ['BOOKED', 'CHECKED_IN', 'IN_CONSULTATION', 'COMPLETED', 'CANCELLED', 'NO_SHOW'] as const;
const LABEL: Record<string, string> = {
  BOOKED: 'Booked', CHECKED_IN: 'Checked in', IN_CONSULTATION: 'In consultation', COMPLETED: 'Completed',
  CANCELLED: 'Cancelled', NO_SHOW: 'No show',
};

const time = (iso: string, tz: string) =>
  new Intl.DateTimeFormat('en-IN', { timeZone: tz, day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: true }).format(new Date(iso));

type Action = { appt: Appointment; kind: 'check-in' | 'cancel' | 'no-show' };

export function AppointmentsView({
  canManage,
  facilities,
  canListFacilities,
}: {
  canManage: boolean;
  facilities: FacilityOption[];
  canListFacilities: boolean;
}) {
  const facilityOptions = useFacilityOptions(facilities, canListFacilities);
  const [booking, setBooking] = useState(false);
  const toast = useToast();
  const qc = useQueryClient();
  const [facilityId, setFacilityId] = useState('');
  const [date, setDate] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [action, setAction] = useState<Action | null>(null);

  const list = useList<Appointment>('appointments', {
    facilityId: facilityId || undefined,
    date: date || undefined,
    status: status || undefined,
    page,
    pageSize: 10,
  });

  const run = useMutation({
    mutationFn: ({ appt, kind }: Action) =>
      apiRequest(`appointments/${appt.id}/${kind}`, { method: 'POST', body: kind === 'cancel' ? { reason: 'Cancelled by administrator' } : {} }),
    onSuccess: (_d, a) => {
      toast.success(a.kind === 'check-in' ? 'Patient checked in' : a.kind === 'cancel' ? 'Appointment cancelled' : 'Marked as no-show');
      setAction(null);
      void qc.invalidateQueries({ queryKey: ['list', 'appointments'] });
    },
    onError: (e: unknown) => {
      toast.error((e as Error).message);
      setAction(null);
    },
  });

  const columns: Column<Appointment>[] = [
    { key: 'when', header: 'Date & time', cell: (a) => time(a.startsAt, 'Asia/Kolkata') },
    {
      key: 'patient',
      header: 'Patient',
      cell: (a) => (
        <div>
          <p className="font-medium">{a.patient.fullName}</p>
          <p className="text-xs text-muted">{a.patient.uhid}</p>
        </div>
      ),
    },
    { key: 'doctor', header: 'Doctor', cell: (a) => a.doctor.fullName },
    { key: 'token', header: 'Token', cell: (a) => a.tokenNumber ?? <span className="text-muted">—</span> },
    { key: 'status', header: 'Status', cell: (a) => <StatusBadge status={a.status} label={LABEL[a.status]} /> },
    ...(canManage
      ? [
          {
            key: 'actions',
            header: 'Actions',
            className: 'text-right',
            cell: (a: Appointment) => (
              <div className="flex justify-end gap-2">
                {a.status === 'BOOKED' ? (
                  <>
                    <Button size="sm" variant="secondary" onClick={() => setAction({ appt: a, kind: 'check-in' })}>
                      Check in
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setAction({ appt: a, kind: 'no-show' })}>
                      No show
                    </Button>
                  </>
                ) : null}
                {a.status === 'BOOKED' || a.status === 'CHECKED_IN' ? (
                  <Button size="sm" variant="ghost" onClick={() => setAction({ appt: a, kind: 'cancel' })}>
                    Cancel
                  </Button>
                ) : null}
              </div>
            ),
          },
        ]
      : []),
  ];

  const copy = action
    ? {
        'check-in': { title: 'Check in patient?', msg: `${action.appt.patient.fullName} will be added to the OPD queue.`, label: 'Check in', danger: false },
        cancel: { title: 'Cancel appointment?', msg: `${action.appt.patient.fullName}'s appointment will be cancelled.`, label: 'Cancel appointment', danger: true },
        'no-show': { title: 'Mark as no-show?', msg: `${action.appt.patient.fullName} did not attend.`, label: 'Mark no-show', danger: true },
      }[action.kind]
    : null;

  return (
    <div>
      <PageHeader
        title="Appointments"
        description="Review and manage scheduled appointments."
        actions={
          canManage ? (
            <Button disabled={facilityOptions.length === 0} onClick={() => setBooking(true)}>
              <Plus className="h-4 w-4" aria-hidden /> Book appointment
            </Button>
          ) : undefined
        }
      />
      <Card>
        <div className="flex flex-wrap gap-3 border-b border-line p-4">
          <Select aria-label="Facility" value={facilityId} onChange={(e) => { setFacilityId(e.target.value); setPage(1); }} className="w-full sm:w-52">
            <option value="">All facilities</option>
            {facilityOptions.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </Select>
          <Input aria-label="Date" type="date" value={date} onChange={(e) => { setDate(e.target.value); setPage(1); }} className="w-44" />
          <Select aria-label="Status" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} className="w-48">
            <option value="">All statuses</option>
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {LABEL[s]}
              </option>
            ))}
          </Select>
          {date || status || facilityId ? (
            <Button variant="ghost" onClick={() => { setDate(''); setStatus(''); setFacilityId(''); setPage(1); }}>
              Clear filters
            </Button>
          ) : null}
        </div>
        <DataTable
          columns={columns}
          rows={list.data?.items}
          rowKey={(a) => a.id}
          loading={list.isLoading || list.isFetching}
          error={list.isError ? (list.error as Error).message : null}
          onRetry={() => void list.refetch()}
          emptyTitle="No appointments found"
          emptyDescription="Try a different date, facility or status."
          page={page}
          pageSize={10}
          total={list.data?.total ?? 0}
          onPageChange={setPage}
        />
      </Card>
      <BookAppointmentModal open={booking} facilities={facilityOptions} onClose={() => setBooking(false)} />
      <ConfirmDialog
        open={!!action}
        title={copy?.title ?? ''}
        message={copy?.msg ?? ''}
        confirmLabel={copy?.label ?? ''}
        danger={copy?.danger}
        loading={run.isPending}
        onConfirm={() => action && run.mutate(action)}
        onClose={() => setAction(null)}
      />
    </div>
  );
}
