'use client';

import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { ErrorState, Skeleton } from '@/components/ui/states';
import { apiRequest } from '@/lib/client-api';
import { formatDateTime } from '@/lib/format';

interface Issue { severity: 'error' | 'warning'; path: string; message: string }
interface FhirDoc {
  id: string; sourceType: string; profile: string; version: number; createdAt: string; supersededAt: string | null; withdrawnReason: string | null;
  precheck: 'PASSED' | 'FAILED'; precheckIssues: Issue[]; validation: 'NOT_RUN' | 'PASSED' | 'FAILED'; validationIssues: Issue[] | null;
}
const PROFILE_LABELS: Record<string, string> = {
  OPConsultRecord: 'Consultation', PrescriptionRecord: 'Prescription', DiagnosticReportRecord: 'Diagnostic report', DischargeSummaryRecord: 'Discharge summary',
};

/**
 * The NRCeS FHIR documents generated for a patient, with the result of the structural pre-check and, when the
 * server has it configured, the official HL7 validator. Nothing here is shared with ABDM yet.
 */
export function FhirDocuments({ patientId }: { patientId: string }) {
  const [showOld, setShowOld] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const q = useQuery({
    queryKey: ['fhir-documents', patientId],
    queryFn: () => apiRequest<{ items: FhirDoc[]; validator: { configured: boolean } }>('fhir-documents', { query: { patientId } }),
  });
  if (q.isError) return <Card className="mt-4"><ErrorState message={(q.error as Error).message} onRetry={() => void q.refetch()} /></Card>;
  if (!q.data) return <Skeleton className="mt-4 h-24" />;
  const rows = q.data.items.filter((d) => showOld || !d.supersededAt);
  if (!q.data.items.length) return null;
  return (
    <Card className="mt-4">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line p-4">
        <div>
          <p className="font-semibold">Health records (FHIR)</p>
          <p className="text-xs text-muted">
            Generated from finalised records for ABDM. Not shared yet.
            {q.data.validator.configured ? '' : ' The official HL7 validator is not configured on this server; only the structural pre-check has run.'}
          </p>
        </div>
        <label className="flex items-center gap-2 text-xs text-muted">
          <input type="checkbox" checked={showOld} onChange={(e) => setShowOld(e.target.checked)} /> Show earlier versions
        </label>
      </div>
      <ul className="divide-y divide-line">
        {rows.map((d) => {
          const errors = d.precheckIssues.filter((i) => i.severity === 'error');
          return (
            <li key={d.id} className="px-5 py-3 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <span className={`font-medium ${d.supersededAt ? 'text-muted line-through' : ''}`}>{PROFILE_LABELS[d.profile] ?? d.profile}</span>
                <span className="text-xs text-muted">v{d.version} · {formatDateTime(d.createdAt)}</span>
                <Badge tone={d.precheck === 'PASSED' ? 'success' : 'danger'}>{d.precheck === 'PASSED' ? 'Pre-check passed' : `Pre-check: ${errors.length} problem${errors.length > 1 ? 's' : ''}`}</Badge>
                <Badge tone={d.validation === 'PASSED' ? 'success' : d.validation === 'FAILED' ? 'danger' : 'neutral'}>
                  {d.validation === 'NOT_RUN' ? 'Not validated' : d.validation === 'PASSED' ? 'Validated' : 'Validation failed'}
                </Badge>
                {d.withdrawnReason ? <Badge tone="warning">Withdrawn: {d.withdrawnReason}</Badge> : null}
                {errors.length || d.validationIssues?.length ? (
                  <button type="button" className="text-xs font-medium text-primary" onClick={() => setOpen(open === d.id ? null : d.id)}>
                    {open === d.id ? 'Hide problems' : 'Show problems'}
                  </button>
                ) : null}
                <a href={`/api/bff/fhir-documents/${d.id}`} target="_blank" rel="noopener noreferrer" className="text-xs font-medium text-primary hover:underline">View JSON</a>
              </div>
              {open === d.id ? (
                <ul className="mt-2 list-disc space-y-1 pl-5 text-xs">
                  {[...errors, ...(d.validationIssues ?? []).filter((i) => i.severity === 'error')].map((i, n) => (
                    <li key={n}><span className="text-danger">{i.message}</span>{i.path ? <span className="text-muted"> ({i.path})</span> : null}</li>
                  ))}
                </ul>
              ) : null}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
