'use client';

import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { Badge } from '@/components/ui/badge';
import { ErrorState, Skeleton } from '@/components/ui/states';
import { apiRequest } from '@/lib/client-api';
import { formatDate } from '@/lib/format';
import type { PatientAbha } from './types';

/** ABHA status inside the patient profile. The UHID stays the hospital's identifier. */
export function PatientAbhaPanel({ patientId, uhid, canManage }: { patientId: string; uhid: string; canManage: boolean }) {
  const q = useQuery({ queryKey: ['patient-abha', patientId], queryFn: () => apiRequest<PatientAbha>(`abdm/patients/${patientId}`) });
  if (q.isError) return <ErrorState message={(q.error as Error).message} onRetry={() => void q.refetch()} />;
  if (!q.data) return <Skeleton className="h-32" />;
  const a = q.data;
  return (
    <div className="space-y-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        {a.status === 'VERIFIED' ? <Badge tone="success">ABHA verified</Badge> : null}
        {a.status === 'SELF_SHARED' ? <Badge tone="warning">Shared by patient, not verified</Badge> : null}
        {!a.linked ? <Badge>No ABHA linked</Badge> : null}
        {a.simulated ? <Badge tone="warning">Simulated</Badge> : null}
      </div>
      <dl className="grid gap-2 sm:grid-cols-2">
        <div><dt className="text-xs text-muted">Hospital patient ID (UHID)</dt><dd className="font-medium">{uhid}</dd></div>
        <div><dt className="text-xs text-muted">ABHA number</dt><dd className="font-medium">{a.abhaNumber ?? 'Not linked'}</dd></div>
        {a.verifiedAt ? <div><dt className="text-xs text-muted">Verified on</dt><dd>{formatDate(a.verifiedAt)}</dd></div> : null}
        {a.transactionReference ? <div><dt className="text-xs text-muted">Transaction reference</dt><dd className="break-all">{a.transactionReference}</dd></div> : null}
      </dl>
      <div>
        <p className="text-xs text-muted">ABHA addresses</p>
        {a.addresses.length === 0 ? <p>None</p> : null}
        <ul className="space-y-1">
          {a.addresses.map((x) => (
            <li key={`${x.abhaAddress}-${x.linkedAt}`} className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{x.abhaAddress}</span>
              {x.preferred ? <Badge tone="info">Current</Badge> : null}
              {x.verified ? <Badge tone="success">Verified</Badge> : <Badge>Not verified</Badge>}
              <span className="text-xs text-muted">linked {formatDate(x.linkedAt)}</span>
            </li>
          ))}
        </ul>
      </div>
      {canManage ? (
        <Link className="font-semibold text-primary underline" href={`/abha?patientId=${patientId}`}>
          {a.status === 'VERIFIED' ? 'Verify again or add an address' : 'Verify or create ABHA for this patient'}
        </Link>
      ) : null}
    </div>
  );
}
