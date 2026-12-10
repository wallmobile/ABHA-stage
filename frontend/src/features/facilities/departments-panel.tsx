'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/form';
import { ErrorState, Skeleton } from '@/components/ui/states';
import { useToast } from '@/components/ui/toast';
import { apiRequest } from '@/lib/client-api';

interface Department { id: string; name: string; isActive: boolean }

/** Departments of one facility (for example General Medicine). Doctors can pick one when completing a consultation. */
export function DepartmentsPanel({ facilityId }: { facilityId: string }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [name, setName] = useState('');
  const key = ['departments', facilityId];
  const q = useQuery({ queryKey: key, queryFn: () => apiRequest<{ items: Department[] }>('departments', { query: { facilityId, includeInactive: true } }) });
  const done = () => void qc.invalidateQueries({ queryKey: key });
  const add = useMutation({
    mutationFn: () => apiRequest('departments', { method: 'POST', body: { facilityId, name: name.trim() } }),
    onSuccess: () => { toast.success('Department added'); setName(''); done(); },
    onError: (e: Error) => toast.error(e.message),
  });
  const toggle = useMutation({
    mutationFn: (d: Department) => apiRequest(`departments/${d.id}`, { method: 'PATCH', body: { isActive: !d.isActive } }),
    onSuccess: done,
    onError: (e: Error) => toast.error(e.message),
  });
  if (q.isError) return <ErrorState message={(q.error as Error).message} onRetry={() => void q.refetch()} />;
  if (!q.data) return <Skeleton className="h-32" />;
  return (
    <div className="space-y-4">
      {q.data.items.length === 0 ? <p className="text-sm text-muted">No departments yet.</p> : (
        <ul className="divide-y divide-line">
          {q.data.items.map((d) => (
            <li key={d.id} className="flex items-center justify-between gap-3 py-2 text-sm">
              <span className="flex items-center gap-2">
                <span className={d.isActive ? 'font-medium' : 'text-muted line-through'}>{d.name}</span>
                {d.isActive ? null : <Badge>Inactive</Badge>}
              </span>
              <Button variant="ghost" size="sm" loading={toggle.isPending && toggle.variables?.id === d.id} onClick={() => toggle.mutate(d)}>
                {d.isActive ? 'Deactivate' : 'Activate'}
              </Button>
            </li>
          ))}
        </ul>
      )}
      <form className="flex items-end gap-2" onSubmit={(e) => { e.preventDefault(); add.mutate(); }}>
        <div className="flex-1">
          <Field label="New department" htmlFor="deptName"><Input id="deptName" value={name} onChange={(e) => setName(e.target.value)} placeholder="For example General Medicine" /></Field>
        </div>
        <Button type="submit" loading={add.isPending} disabled={name.trim().length < 2}>Add</Button>
      </form>
    </div>
  );
}
