'use client';

import { Search } from 'lucide-react';
import { useState } from 'react';
import { StatusBadge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, PageHeader } from '@/components/ui/card';
import { DataTable, type Column } from '@/components/ui/data-table';
import { Input } from '@/components/ui/form';
import { Modal } from '@/components/ui/modal';
import { EmptyState, ErrorState } from '@/components/ui/states';
import type { Admission } from '@/features/admissions/admissions-view';
import { EncounterReports } from '@/features/diagnostics/diagnostics';
import { FhirDocuments } from '@/features/fhir/fhir-documents';
import { PatientCareContexts, PatientConsents } from '@/features/abdm/care-contexts';
import { formatDateTime } from '@/lib/format';
import { useDebounced, useList } from '@/lib/hooks';
import { PatientEmr } from '@/features/emr/patient-emr';
import type { Patient } from '@/lib/types';

interface Encounter {
  id: string;
  status: string;
  startedAt: string;
  completedAt: string | null;
  department?: { id: string; name: string } | null;
  diagnoses: { description: string; code: string | null; type: string }[];
  prescriptions?: { id: string; status: string; version: number; supersededAt: string | null }[];
}

/** Opens the printable prescription; the browser's PDF viewer prints it. */
export function PrescriptionLinks({ list }: { list: NonNullable<Encounter['prescriptions']> }) {
  if (!list.length) return <span className="text-muted">None</span>;
  return (
    <span className="flex flex-wrap gap-x-3 gap-y-1">
      {list.map((rx, i) => (
        <a
          key={rx.id}
          href={`/api/bff/prescriptions/${rx.id}/pdf`}
          target="_blank"
          rel="noopener noreferrer"
          className={`text-sm font-medium underline-offset-2 hover:underline ${rx.status === 'CANCELLED' ? 'text-muted line-through' : 'text-primary'}`}
          title={rx.supersededAt ? 'Replaced by a revision' : rx.status === 'CANCELLED' ? 'Cancelled' : 'Open to print'}
        >
          Rx {i + 1}{rx.version > 1 ? ` v${rx.version}` : ''} PDF
        </a>
      ))}
    </span>
  );
}

function History({ patient, meId, canUpload }: { patient: Patient; meId: string; canUpload: boolean }) {
  const [page, setPage] = useState(1);
  const [reports, setReports] = useState<Encounter | null>(null);
  const list = useList<Encounter>(`patients/${patient.id}/encounters`, { page, pageSize: 10 });

  const columns: Column<Encounter>[] = [
    { key: 'date', header: 'Visit', cell: (e) => formatDateTime(e.startedAt) },
    { key: 'status', header: 'Status', cell: (e) => <StatusBadge status={e.status === 'OPEN' ? 'IN_CONSULTATION' : e.status} label={e.status === 'OPEN' ? 'Open' : 'Completed'} /> },
    { key: 'dept', header: 'Department', cell: (e) => e.department?.name ?? <span className="text-muted">—</span> },
    {
      key: 'dx',
      header: 'Diagnoses',
      cell: (e) =>
        e.diagnoses.length === 0 ? (
          <span className="text-muted">None recorded</span>
        ) : (
          e.diagnoses.map((d) => d.description).join(', ')
        ),
    },
    { key: 'rx', header: 'Prescriptions', cell: (e) => <PrescriptionLinks list={e.prescriptions ?? []} /> },
    {
      key: 'reports',
      header: '',
      cell: (e) => <Button size="sm" variant="secondary" onClick={() => setReports(e)}>Reports</Button>,
    },
  ];

  return (
    <Card className="mt-4">
      <div className="border-b border-line p-4">
        <p className="font-semibold">{patient.fullName}</p>
        <p className="text-xs text-muted">{patient.uhid} · Encounter history</p>
      </div>
      <DataTable
        columns={columns}
        rows={list.data?.items}
        rowKey={(e) => e.id}
        loading={list.isLoading || list.isFetching}
        error={list.isError ? (list.error as Error).message : null}
        onRetry={() => void list.refetch()}
        emptyTitle="No encounters yet"
        page={page}
        pageSize={10}
        total={list.data?.total ?? 0}
        onPageChange={setPage}
      />
      <Modal open={!!reports} onClose={() => setReports(null)} title={reports ? `Reports · visit of ${formatDateTime(reports.startedAt)}` : ''} wide>
        {reports ? <EncounterReports encounterId={reports.id} meId={meId} canUpload={canUpload} /> : null}
      </Modal>
    </Card>
  );
}

/** Inpatient stays, with the final discharge summary to print. */
function Admissions({ patient }: { patient: Patient }) {
  const list = useList<Admission>('admissions', { patientId: patient.id, pageSize: 20 });
  const rows = (list.data?.items ?? []).filter((a) => a.status !== 'CANCELLED');
  if (!rows.length) return null;
  return (
    <Card className="mt-4">
      <div className="border-b border-line p-4"><p className="font-semibold">Admissions</p></div>
      <ul className="divide-y divide-line">
        {rows.map((a) => (
          <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 text-sm">
            <span>
              <span className="font-medium">{formatDateTime(a.admittedAt)}</span>
              {a.dischargedAt ? <> to {formatDateTime(a.dischargedAt)}</> : <span className="ml-2"><StatusBadge status="IN_PROCESS" label="Admitted" /></span>}
              <span className="ml-2 text-muted">{a.reason}</span>
            </span>
            {a.currentSummary?.status === 'FINAL' ? (
              <a href={`/api/bff/discharge-summaries/${a.currentSummary.id}/pdf`} target="_blank" rel="noopener noreferrer" className="font-medium text-primary hover:underline">
                Discharge summary PDF
              </a>
            ) : null}
          </li>
        ))}
      </ul>
    </Card>
  );
}

export function ClinicalView({ meId, canRecordHistory = false, canAdmissions = false }: { meId: string; canRecordHistory?: boolean; canAdmissions?: boolean }) {
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<Patient | null>(null);
  const q = useDebounced(search.trim());
  const results = useList<Patient>('patients', { q, pageSize: 8 }, q.length >= 2);

  return (
    <div>
      <PageHeader
        title="Clinical Records"
        description="Look up a patient to review allergies, history and encounters. Access to clinical records is audited."
      />
      <Card>
        <div className="border-b border-line p-4">
          <div className="relative max-w-md">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
            <Input
              aria-label="Find patient"
              placeholder="Find a patient by name, UHID or phone"
              className="pl-9"
              value={search}
              onChange={(e) => { setSearch(e.target.value); setSelected(null); }}
            />
          </div>
        </div>
        {q.length < 2 ? (
          <EmptyState title="Search for a patient" description="Enter at least 2 characters." />
        ) : results.isError ? (
          <ErrorState message={(results.error as Error).message} onRetry={() => void results.refetch()} />
        ) : results.data?.items.length === 0 ? (
          <EmptyState title="No patients match" />
        ) : (
          <ul className="divide-y divide-line">
            {results.data?.items.map((p) => (
              <li key={p.id}>
                <button
                  type="button"
                  onClick={() => setSelected(p)}
                  aria-pressed={selected?.id === p.id}
                  className={`flex w-full items-center justify-between px-5 py-3 text-left text-sm hover:bg-canvas ${selected?.id === p.id ? 'bg-primary-soft' : ''}`}
                >
                  <span className="font-medium">{p.fullName}</span>
                  <code className="text-xs text-muted">{p.uhid}</code>
                </button>
              </li>
            ))}
          </ul>
        )}
      </Card>
      {selected ? (
        <>
          <PatientEmr key={selected.id} patientId={selected.id} canRecord={canRecordHistory} />
          {canAdmissions ? <Admissions patient={selected} /> : null}
          <History patient={selected} meId={meId} canUpload={canRecordHistory} />
          <PatientCareContexts key={`cc-${selected.id}`} patientId={selected.id} canLink />
          <PatientConsents key={`consent-${selected.id}`} patientId={selected.id} />
          <FhirDocuments key={`fhir-${selected.id}`} patientId={selected.id} />
        </>
      ) : null}
    </div>
  );
}
