'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/form';
import { Modal } from '@/components/ui/modal';
import { useToast } from '@/components/ui/toast';
import { apiRequest, ApiError } from '@/lib/client-api';
import { useDebounced, useList, type FacilityOption } from '@/lib/hooks';
import type { Patient } from '@/lib/types';
import { cn } from '@/lib/cn';

interface Slot {
  startsAt: string;
  endsAt: string;
  available: boolean;
}

const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

function Form({ facilities, onDone }: { facilities: FacilityOption[]; onDone: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  // One key per opened dialog: a double-click or retry cannot create two bookings.
  const [idemKey] = useState(() => crypto.randomUUID());

  const [facilityId, setFacilityId] = useState(facilities[0]?.id ?? '');
  const [doctorId, setDoctorId] = useState('');
  const [date, setDate] = useState(today());
  const [slot, setSlot] = useState('');
  const [reason, setReason] = useState('');
  const [search, setSearch] = useState('');
  const [patient, setPatient] = useState<Patient | null>(null);
  const q = useDebounced(search.trim());

  const patients = useList<Patient>('patients', { q, pageSize: 5 }, !patient && q.length >= 2);
  const doctors = useQuery({
    queryKey: ['doctors', facilityId],
    enabled: !!facilityId,
    queryFn: ({ signal }) => apiRequest<{ items: { id: string; fullName: string }[] }>('doctors', { query: { facilityId }, signal }),
  });
  const availability = useQuery({
    queryKey: ['availability', doctorId, facilityId, date],
    enabled: !!doctorId && !!facilityId && /^\d{4}-\d{2}-\d{2}$/.test(date),
    queryFn: ({ signal }) =>
      apiRequest<{ timezone: string; slots: Slot[] }>(`doctors/${doctorId}/availability`, { query: { facilityId, date }, signal }),
  });

  const book = useMutation({
    mutationFn: () =>
      apiRequest('appointments', {
        method: 'POST',
        headers: { 'Idempotency-Key': idemKey },
        body: { patientId: patient!.id, doctorId, facilityId, startsAt: slot, reason: reason.trim() || undefined },
      }),
    onSuccess: () => {
      toast.success('Appointment booked');
      void qc.invalidateQueries({ queryKey: ['list', 'appointments'] });
      void qc.invalidateQueries({ queryKey: ['dashboard'] });
      onDone();
    },
    onError: (e: unknown) => {
      const err = e as ApiError;
      if (err.status === 409) {
        toast.error('That slot was just taken. Pick another time.');
        setSlot('');
        void availability.refetch();
      } else toast.error(err.message);
    },
  });

  const timeZone = availability.data?.timezone ?? 'Asia/Kolkata';
  const fmt = useMemo(
    () => new Intl.DateTimeFormat('en-IN', { timeZone, hour: '2-digit', minute: '2-digit', hour12: true }),
    [timeZone],
  );
  const canSubmit = !!patient && !!doctorId && !!slot;

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (canSubmit) book.mutate();
      }}
    >
      <Field label="Patient" htmlFor="patient-search">
        {patient ? (
          <div className="flex items-center justify-between rounded-lg border border-line bg-canvas px-3 py-2 text-sm">
            <span>
              <span className="font-medium">{patient.fullName}</span> <code className="text-xs text-muted">{patient.uhid}</code>
            </span>
            <button type="button" className="text-xs font-medium text-primary" onClick={() => { setPatient(null); setSearch(''); }}>
              Change
            </button>
          </div>
        ) : (
          <>
            <Input
              id="patient-search"
              placeholder="Search by name, UHID or phone"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            {q.length >= 2 ? (
              <ul className="mt-1 max-h-40 overflow-y-auto rounded-lg border border-line">
                {patients.isLoading ? <li className="px-3 py-2 text-sm text-muted">Searching…</li> : null}
                {patients.data?.items.length === 0 ? <li className="px-3 py-2 text-sm text-muted">No patients match.</li> : null}
                {patients.data?.items.map((p) => (
                  <li key={p.id}>
                    <button type="button" className="flex w-full justify-between px-3 py-2 text-left text-sm hover:bg-canvas" onClick={() => setPatient(p)}>
                      <span>{p.fullName}</span>
                      <code className="text-xs text-muted">{p.uhid}</code>
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </>
        )}
      </Field>

      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Facility" htmlFor="facility">
          <Select id="facility" value={facilityId} onChange={(e) => { setFacilityId(e.target.value); setDoctorId(''); setSlot(''); }}>
            {facilities.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Doctor" htmlFor="doctor">
          <Select id="doctor" value={doctorId} onChange={(e) => { setDoctorId(e.target.value); setSlot(''); }}>
            <option value="">{doctors.isLoading ? 'Loading…' : 'Select doctor'}</option>
            {doctors.data?.items.map((d) => (
              <option key={d.id} value={d.id}>
                {d.fullName}
              </option>
            ))}
          </Select>
        </Field>
      </div>

      <Field label="Date" htmlFor="date">
        <Input id="date" type="date" min={today()} value={date} onChange={(e) => { setDate(e.target.value); setSlot(''); }} />
      </Field>

      <div>
        <p className="mb-1 text-xs font-medium text-muted">Available slots</p>
        {!doctorId ? (
          <p className="text-sm text-muted">Choose a doctor to see their slots.</p>
        ) : availability.isLoading ? (
          <p className="text-sm text-muted">Loading slots…</p>
        ) : availability.isError ? (
          <p role="alert" className="text-sm text-danger">{(availability.error as Error).message}</p>
        ) : availability.data?.slots.length === 0 ? (
          <p className="text-sm text-muted">This doctor has no schedule on the selected date.</p>
        ) : (
          <div role="radiogroup" aria-label="Available slots" className="grid grid-cols-3 gap-2 sm:grid-cols-4">
            {availability.data?.slots.map((s) => (
              <button
                key={s.startsAt}
                type="button"
                role="radio"
                aria-checked={slot === s.startsAt}
                disabled={!s.available}
                onClick={() => setSlot(s.startsAt)}
                className={cn(
                  'rounded-lg border px-2 py-2 text-sm',
                  s.available ? 'border-line hover:border-primary' : 'cursor-not-allowed border-line bg-canvas text-slate-400 line-through',
                  slot === s.startsAt && 'border-primary bg-primary-soft font-semibold text-primary',
                )}
              >
                {fmt.format(new Date(s.startsAt))}
              </button>
            ))}
          </div>
        )}
      </div>

      <Field label="Reason (optional)" htmlFor="reason">
        <Input id="reason" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
      </Field>

      <div className="flex justify-end gap-2 pt-2">
        <Button variant="secondary" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" disabled={!canSubmit} loading={book.isPending}>
          Book appointment
        </Button>
      </div>
    </form>
  );
}

export function BookAppointmentModal({
  open,
  facilities,
  onClose,
}: {
  open: boolean;
  facilities: FacilityOption[];
  onClose: () => void;
}) {
  return (
    <Modal open={open} onClose={onClose} title="Book appointment">
      {open ? <Form facilities={facilities} onDone={onClose} /> : null}
    </Modal>
  );
}
