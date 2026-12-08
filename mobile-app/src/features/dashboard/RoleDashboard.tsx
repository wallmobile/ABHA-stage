import { useQuery } from '@tanstack/react-query';
import { ReactNode } from 'react';
import { apiFetch } from '../../api/client';
import { useAuth } from '../auth/AuthContext';
import { formatTime } from '../appointments/time';
import { formatMoney } from '../billing/money';
import { DashboardLayout, DashboardModel, Tone } from './DashboardLayout';

/** Roles that get a dashboard, in priority order when a user holds several. */
const ROLE_ORDER = ['SUPER_ADMIN', 'HOSPITAL_ADMIN', 'DOCTOR', 'RECEPTIONIST', 'NURSE', 'LAB_STAFF', 'PHARMACIST', 'BILLING_STAFF'] as const;
export type DashboardRole = (typeof ROLE_ORDER)[number];

const ROLE_META: Record<DashboardRole, { label: string; accent: string }> = {
  SUPER_ADMIN: { label: 'Super Admin', accent: '#1E3A8A' },
  HOSPITAL_ADMIN: { label: 'Hospital Admin', accent: '#4F46E5' },
  DOCTOR: { label: 'Doctor', accent: '#2563EB' },
  RECEPTIONIST: { label: 'Receptionist', accent: '#7C3AED' },
  NURSE: { label: 'Nurse', accent: '#0D9488' },
  LAB_STAFF: { label: 'Lab Technician', accent: '#EA580C' },
  PHARMACIST: { label: 'Pharmacist', accent: '#6D28D9' },
  BILLING_STAFF: { label: 'Billing Staff', accent: '#DB2777' },
};

export function dashboardRoleFor(roles: string[] | undefined): DashboardRole | null {
  return ROLE_ORDER.find((r) => roles?.includes(r)) ?? null;
}

interface Appt {
  id: string;
  startsAt: string;
  status: 'BOOKED' | 'CHECKED_IN' | 'IN_CONSULTATION' | 'COMPLETED' | 'CANCELLED' | 'NO_SHOW';
  tokenNumber: number | null;
  patient: { fullName: string; uhid: string };
  doctor: { fullName: string };
}
interface Paged<T> {
  items: T[];
  total?: number;
}

const count = <T,>(p: Paged<T> | undefined) => p?.total ?? p?.items.length ?? 0;
const n = (v: number) => String(v);

const APPT_BADGE: Record<Appt['status'], { text: string; tone: Tone }> = {
  BOOKED: { text: 'Booked', tone: 'info' },
  CHECKED_IN: { text: 'Waiting', tone: 'warning' },
  IN_CONSULTATION: { text: 'In consultation', tone: 'info' },
  COMPLETED: { text: 'Completed', tone: 'success' },
  CANCELLED: { text: 'Cancelled', tone: 'neutral' },
  NO_SHOW: { text: 'No-show', tone: 'danger' },
};

type Shell = { model: DashboardModel | undefined; loading: boolean; error: boolean; retry: () => void };

function Frame({ role, shell }: { role: DashboardRole; shell: Shell }) {
  const { me } = useAuth();
  const meta = ROLE_META[role];
  return (
    <DashboardLayout
      name={me?.fullName ?? ''}
      roleLabel={meta.label}
      accent={meta.accent}
      model={shell.model}
      loading={shell.loading}
      error={shell.error}
      onRetry={shell.retry}
    />
  );
}

/** Doctor / Receptionist / Nurse all read the same facility queue and slice it differently. */
function useQueueShell(role: 'DOCTOR' | 'RECEPTIONIST' | 'NURSE'): Shell {
  const { facility, me } = useAuth();
  const tz = facility?.timezone ?? 'Asia/Kolkata';
  const doctorFilter = role === 'DOCTOR' && me ? `&doctorId=${me.id}` : '';
  const q = useQuery({
    queryKey: ['dash-queue', facility?.id, doctorFilter],
    enabled: !!facility,
    refetchInterval: 30_000,
    queryFn: ({ signal }) =>
      apiFetch<{ items: Appt[] }>(`/api/v1/appointments/queue/today?facilityId=${facility!.id}${doctorFilter}`, { signal }),
  });
  const items = q.data?.items ?? [];
  const by = (...s: Appt['status'][]) => items.filter((a) => s.includes(a.status)).length;

  let model: DashboardModel | undefined;
  if (q.data) {
    const rows = items.slice(0, 5).map((a) => ({
      id: a.id,
      title: a.patient.fullName,
      subtitle: role === 'DOCTOR' ? a.patient.uhid : `${a.patient.uhid} · ${a.doctor.fullName}`,
      trailing: formatTime(a.startsAt, tz),
      badge: APPT_BADGE[a.status],
    }));
    if (role === 'DOCTOR') {
      model = {
        hero: { label: "Today's Appointments", value: n(items.length) },
        tiles: [
          { label: 'Completed', value: n(by('COMPLETED')) },
          { label: 'Waiting', value: n(by('CHECKED_IN')) },
          { label: 'In consultation', value: n(by('IN_CONSULTATION')) },
        ],
        listTitle: 'Next appointments',
        rows,
        emptyText: 'No appointments today.',
      };
    } else if (role === 'RECEPTIONIST') {
      model = {
        hero: { label: "Today's Appointments", value: n(items.length) },
        tiles: [
          { label: 'Checked in', value: n(by('CHECKED_IN', 'IN_CONSULTATION', 'COMPLETED')) },
          { label: 'Waiting', value: n(by('CHECKED_IN')) },
          { label: 'Scheduled', value: n(by('BOOKED')) },
        ],
        listTitle: 'OPD queue',
        rows,
        emptyText: 'Nobody is waiting.',
      };
    } else {
      model = {
        hero: { label: 'Patients Waiting', value: n(by('CHECKED_IN')) },
        tiles: [
          { label: 'In consultation', value: n(by('IN_CONSULTATION')) },
          { label: 'Completed', value: n(by('COMPLETED')) },
          { label: 'Scheduled', value: n(by('BOOKED')) },
        ],
        listTitle: 'Patients today',
        rows,
        emptyText: 'No patients today.',
      };
    }
  }
  return { model, loading: q.isLoading, error: q.isError, retry: () => void q.refetch() };
}

function QueueDashboard({ role }: { role: 'DOCTOR' | 'RECEPTIONIST' | 'NURSE' }) {
  return <Frame role={role} shell={useQueueShell(role)} />;
}

function useLabShell(): Shell {
  const { facility } = useAuth();
  const q = (status: string, size: number) =>
    // eslint-disable-next-line react-hooks/rules-of-hooks -- fixed call order: always four stages
    useQuery({
      queryKey: ['dash-lab', facility?.id, status],
      enabled: !!facility,
      refetchInterval: 30_000,
      queryFn: ({ signal }) =>
        apiFetch<
          Paged<{ id: string; testName: string; priority: string; encounter: { patient: { fullName: string } } }>
        >(`/api/v1/lab-orders?facilityId=${facility!.id}&status=${status}&pageSize=${size}`, { signal }),
    });
  const ordered = q('ORDERED', 5);
  const collected = q('SAMPLE_COLLECTED', 1);
  const processing = q('IN_PROCESS', 1);
  const toApprove = q('RESULT_ENTERED', 1);
  const all = [ordered, collected, processing, toApprove];
  const ready = all.every((x) => x.data);
  const model: DashboardModel | undefined = ready
    ? {
        hero: { label: 'Orders To Collect', value: n(count(ordered.data)) },
        tiles: [
          { label: 'Collected', value: n(count(collected.data)) },
          { label: 'Processing', value: n(count(processing.data)) },
          { label: 'To approve', value: n(count(toApprove.data)) },
        ],
        listTitle: 'Recent lab orders',
        rows: (ordered.data?.items ?? []).map((o) => ({
          id: o.id,
          title: o.encounter.patient.fullName,
          subtitle: o.testName,
          badge: o.priority === 'ROUTINE' ? { text: 'Routine', tone: 'info' as Tone } : { text: o.priority, tone: 'danger' as Tone },
        })),
        emptyText: 'No orders waiting for collection.',
      }
    : undefined;
  return {
    model,
    loading: all.some((x) => x.isLoading),
    error: all.some((x) => x.isError),
    retry: () => all.forEach((x) => void x.refetch()),
  };
}

function LabDashboard() {
  return <Frame role="LAB_STAFF" shell={useLabShell()} />;
}

function PharmacyDashboard() {
  const { facility, can } = useAuth();
  const rx = useQuery({
    queryKey: ['dash-rx', facility?.id],
    enabled: !!facility,
    refetchInterval: 30_000,
    queryFn: ({ signal }) =>
      apiFetch<
        Paged<{ id: string; status: string; items: unknown[]; encounter: { patient: { fullName: string; uhid: string } } }>
      >(`/api/v1/prescriptions?facilityId=${facility!.id}&pageSize=50`, { signal }),
  });
  const low = useQuery({
    queryKey: ['dash-low', facility?.id],
    enabled: !!facility && can('inventory:manage'),
    queryFn: ({ signal }) => apiFetch<Paged<{ id: string }>>(`/api/v1/pharmacy/low-stock?facilityId=${facility!.id}`, { signal }),
  });
  const items = rx.data?.items ?? [];
  const status = (s: string) => items.filter((r) => r.status === s).length;
  const model: DashboardModel | undefined = rx.data
    ? {
        hero: { label: 'Prescriptions To Dispense', value: n(status('ACTIVE') + status('PARTIALLY_DISPENSED')) },
        tiles: [
          { label: 'Dispensed', value: n(status('DISPENSED')) },
          { label: 'Partial', value: n(status('PARTIALLY_DISPENSED')) },
          { label: 'Low stock', value: low.data ? n(count(low.data)) : '–' },
        ],
        listTitle: 'Recent prescriptions',
        rows: items.slice(0, 5).map((r) => ({
          id: r.id,
          title: r.encounter.patient.fullName,
          subtitle: `${r.encounter.patient.uhid} · ${r.items.length} items`,
          badge:
            r.status === 'DISPENSED'
              ? { text: 'Dispensed', tone: 'success' as Tone }
              : r.status === 'PARTIALLY_DISPENSED'
                ? { text: 'Partial', tone: 'warning' as Tone }
                : { text: 'Pending', tone: 'warning' as Tone },
        })),
        emptyText: 'No prescriptions waiting.',
      }
    : undefined;
  return (
    <Frame
      role="PHARMACIST"
      shell={{ model, loading: rx.isLoading, error: rx.isError, retry: () => void rx.refetch() }}
    />
  );
}

function BillingDashboard() {
  const { facility } = useAuth();
  const inv = (status: string) =>
    // eslint-disable-next-line react-hooks/rules-of-hooks -- fixed call order
    useQuery({
      queryKey: ['dash-inv', facility?.id, status],
      enabled: !!facility,
      refetchInterval: 30_000,
      queryFn: ({ signal }) =>
        apiFetch<Paged<{ id: string; number: string | null; status: string; total: number; balance: number }>>(
          `/api/v1/invoices?facilityId=${facility!.id}&status=${status}&pageSize=50`,
          { signal },
        ),
    });
  const issued = inv('ISSUED');
  const partial = inv('PARTIALLY_PAID');
  const paid = inv('PAID');
  const all = [issued, partial, paid];
  const outstanding = [...(issued.data?.items ?? []), ...(partial.data?.items ?? [])].reduce((s, i) => s + i.balance, 0);
  const model: DashboardModel | undefined = all.every((x) => x.data)
    ? {
        hero: { label: 'Outstanding Balance', value: formatMoney(outstanding) },
        tiles: [
          { label: 'Issued', value: n(count(issued.data)) },
          { label: 'Part-paid', value: n(count(partial.data)) },
          { label: 'Paid', value: n(count(paid.data)) },
        ],
        listTitle: 'Open invoices',
        rows: [...(issued.data?.items ?? []), ...(partial.data?.items ?? [])].slice(0, 5).map((i) => ({
          id: i.id,
          title: i.number ?? 'Draft',
          subtitle: `Total ${formatMoney(i.total)}`,
          trailing: formatMoney(i.balance),
          badge:
            i.status === 'PARTIALLY_PAID'
              ? { text: 'Part-paid', tone: 'warning' as Tone }
              : { text: 'Pending', tone: 'warning' as Tone },
        })),
        emptyText: 'No open invoices.',
      }
    : undefined;
  return (
    <Frame
      role="BILLING_STAFF"
      shell={{
        model,
        loading: all.some((x) => x.isLoading),
        error: all.some((x) => x.isError),
        retry: () => all.forEach((x) => void x.refetch()),
      }}
    />
  );
}

function timeAgo(iso: string): string {
  const m = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} hr ago`;
  return `${Math.round(h / 24)} d ago`;
}

const humanize = (action: string) => {
  const s = action.replace(/[._]/g, ' ').trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
};

/** Hospital admin overview from the same aggregate endpoint the web panel uses (counts only, no patient data). */
function HospitalAdminDashboard() {
  const t = useQuery({
    queryKey: ['dash-summary'],
    refetchInterval: 60_000,
    queryFn: ({ signal }) =>
      apiFetch<{
        totals: { patients: number; appointments: number; users: number; activeFacilities: number };
        recentActivity: { id: string; action: string; resourceType: string; actor: string | null; createdAt: string }[];
      }>('/api/v1/dashboard/summary?days=30', { signal }),
  });
  const s = t.data;
  const model: DashboardModel | undefined = s
    ? {
        hero: { label: 'Total Patients', value: n(s.totals.patients) },
        tiles: [
          { label: 'Appointments', value: n(s.totals.appointments) },
          { label: 'Staff', value: n(s.totals.users) },
          { label: 'Facilities', value: n(s.totals.activeFacilities) },
        ],
        listTitle: 'Recent activity',
        rows: s.recentActivity.slice(0, 5).map((a) => ({
          id: a.id,
          title: humanize(a.action),
          subtitle: `${a.actor ?? 'System'} · ${a.resourceType}`,
          trailing: timeAgo(a.createdAt),
        })),
        emptyText: 'No activity yet.',
      }
    : undefined;
  return (
    <Frame
      role="HOSPITAL_ADMIN"
      shell={{ model, loading: t.isLoading, error: t.isError, retry: () => void t.refetch() }}
    />
  );
}

function AdminDashboard() {
  const t = useQuery({
    queryKey: ['dash-tenants'],
    queryFn: ({ signal }) =>
      apiFetch<Paged<{ id: string; name: string; code: string; status: string }>>(`/api/v1/tenants?pageSize=100`, { signal }),
  });
  const items = t.data?.items ?? [];
  const active = items.filter((h) => h.status === 'ACTIVE').length;
  const model: DashboardModel | undefined = t.data
    ? {
        hero: { label: 'Total Hospitals', value: n(count(t.data)) },
        tiles: [
          { label: 'Active', value: n(active) },
          { label: 'Suspended', value: n(items.length - active) },
        ],
        listTitle: 'Recent hospitals',
        rows: items.slice(0, 5).map((h) => ({
          id: h.id,
          title: h.name,
          subtitle: h.code,
          badge: h.status === 'ACTIVE' ? { text: 'Active', tone: 'success' as Tone } : { text: 'Suspended', tone: 'danger' as Tone },
        })),
        emptyText: 'No hospitals yet.',
      }
    : undefined;
  return (
    <Frame
      role="SUPER_ADMIN"
      shell={{ model, loading: t.isLoading, error: t.isError, retry: () => void t.refetch() }}
    />
  );
}

export function RoleDashboard({ role }: { role: DashboardRole }): ReactNode {
  switch (role) {
    case 'DOCTOR':
    case 'RECEPTIONIST':
    case 'NURSE':
      return <QueueDashboard role={role} />;
    case 'LAB_STAFF':
      return <LabDashboard />;
    case 'PHARMACIST':
      return <PharmacyDashboard />;
    case 'BILLING_STAFF':
      return <BillingDashboard />;
    case 'SUPER_ADMIN':
      return <AdminDashboard />;
    case 'HOSPITAL_ADMIN':
      return <HospitalAdminDashboard />;
  }
}
