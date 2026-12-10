'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/form';
import { ErrorState, Skeleton } from '@/components/ui/states';
import { useToast } from '@/components/ui/toast';
import { apiRequest } from '@/lib/client-api';

interface Practitioner {
  qualification: string;
  registrationNumber: string;
  registrationCouncil: string;
  specialty: string | null;
  hprId: string | null;
}

const EMPTY = { qualification: '', registrationNumber: '', registrationCouncil: '', specialty: '', hprId: '' };

/** A doctor's registration details, needed on every clinical record shared through ABDM. */
export function PractitionerForm({ userId, onDone }: { userId: string; onDone: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['practitioner', userId], queryFn: () => apiRequest<Practitioner | Record<string, never>>(`users/${userId}/practitioner`) });
  const [form, setForm] = useState(EMPTY);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const p = q.data as Partial<Practitioner> | undefined;
    if (p?.qualification) {
      setForm({
        qualification: p.qualification, registrationNumber: p.registrationNumber ?? '', registrationCouncil: p.registrationCouncil ?? '',
        specialty: p.specialty ?? '', hprId: p.hprId ?? '',
      });
    }
  }, [q.data]);

  const save = useMutation({
    mutationFn: () =>
      apiRequest(`users/${userId}/practitioner`, {
        method: 'PUT',
        body: { ...form, specialty: form.specialty || undefined, hprId: form.hprId || undefined },
      }),
    onSuccess: () => {
      toast.success('Professional details saved');
      void qc.invalidateQueries({ queryKey: ['practitioner', userId] });
      onDone();
    },
    onError: (e: Error) => setError(e.message),
  });

  if (q.isError) return <ErrorState message={(q.error as Error).message} onRetry={() => void q.refetch()} />;
  if (q.isLoading) return <Skeleton className="h-48" />;
  const set = (k: keyof typeof EMPTY) => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: e.target.value });
  const complete = form.qualification.trim().length >= 2 && form.registrationNumber.trim().length >= 2 && form.registrationCouncil.trim().length >= 2;

  return (
    <form
      className="space-y-4"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (form.hprId && !/^\d{14}$/.test(form.hprId)) return setError('HPR ID must be 14 digits');
        setError(null);
        save.mutate();
      }}
    >
      <Field label="Qualification" htmlFor="pQual" hint="For example: MBBS, MD (Medicine)">
        <Input id="pQual" value={form.qualification} onChange={set('qualification')} />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Medical registration number" htmlFor="pReg">
          <Input id="pReg" value={form.registrationNumber} onChange={set('registrationNumber')} />
        </Field>
        <Field label="Registration council" htmlFor="pCouncil" hint="For example: Karnataka Medical Council">
          <Input id="pCouncil" value={form.registrationCouncil} onChange={set('registrationCouncil')} />
        </Field>
        <Field label="Specialty (optional)" htmlFor="pSpec">
          <Input id="pSpec" value={form.specialty} onChange={set('specialty')} />
        </Field>
        <Field label="HPR ID (optional, 14 digits)" htmlFor="pHpr">
          <Input id="pHpr" inputMode="numeric" maxLength={14} value={form.hprId} onChange={(e) => setForm({ ...form, hprId: e.target.value.replace(/\D/g, '') })} />
        </Field>
      </div>
      {error ? <p role="alert" className="text-sm text-danger">{error}</p> : null}
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onDone}>Cancel</Button>
        <Button type="submit" loading={save.isPending} disabled={!complete}>Save</Button>
      </div>
    </form>
  );
}
