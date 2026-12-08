'use client';

import { useQuery } from '@tanstack/react-query';
import {
  ArrowDownRight, ArrowRight, ArrowUpRight, Building2, CalendarCheck, CalendarDays, ChevronDown, ClipboardList,
  Database, Hospital, MoreHorizontal, Pill, Receipt, Server, Timer, UserPlus, UserRound, Users, Network,
  type LucideIcon,
} from 'lucide-react';
import Link from 'next/link';
import { useMemo, useState, type ReactNode } from 'react';
import { Bar, BarChart, CartesianGrid, Cell, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { StatusBadge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { Select } from '@/components/ui/form';
import { EmptyState, ErrorState, Skeleton } from '@/components/ui/states';
import { cn } from '@/lib/cn';
import { apiRequest } from '@/lib/client-api';
import { activityTitle, formatDate, formatNumber, hospitalTypeLabel, percentChange, timeAgo } from '@/lib/format';
import type { DashboardSummary } from '@/lib/types';

const RANGES = [7, 30, 90] as const;
const PALETTE = ['#2563eb', '#14b8a6', '#f59e0b', '#c4b5fd', '#94a3b8'];

/* ---------- KPI cards ---------- */

function Delta({ current, previous, days }: { current: number; previous: number; days: number }) {
  const pct = percentChange(current, previous);
  return (
    <div className="flex flex-col items-end gap-1 text-right">
      {pct !== null ? (
        <span
          className={cn(
            'inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[11px] font-semibold',
            pct >= 0 ? 'bg-success-soft text-emerald-700' : 'bg-danger-soft text-red-700',
          )}
        >
          {pct >= 0 ? <ArrowUpRight className="h-3 w-3" aria-hidden /> : <ArrowDownRight className="h-3 w-3" aria-hidden />}
          {Math.abs(pct)}%
        </span>
      ) : null}
      <span className="text-[11px] text-muted">
        +{formatNumber(current)} last {days} days
      </span>
    </div>
  );
}

function Kpi({
  icon: Icon, tint, label, value, children,
}: { icon: LucideIcon; tint: string; label: string; value: number; children?: ReactNode }) {
  return (
    <Card className="p-4">
      <div className="flex items-center gap-3">
        <span className={cn('flex h-12 w-12 shrink-0 items-center justify-center rounded-xl', tint)}>
          <Icon className="h-6 w-6" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-xs text-muted">{label}</p>
          <p className="text-[26px] font-bold leading-tight text-ink">{formatNumber(value)}</p>
        </div>
      </div>
      {children ? <div className="mt-2 flex justify-end">{children}</div> : <div className="mt-2 h-[38px]" />}
    </Card>
  );
}

/* ---------- Donut with legend ---------- */

interface Slice {
  name: string;
  value: number;
  color: string;
}

function Donut({ data, centerValue, centerLabel, size = 116 }: { data: Slice[]; centerValue: string; centerLabel: string; size?: number }) {
  const total = data.reduce((n, d) => n + d.value, 0);
  const ring = total === 0 ? [{ name: 'None', value: 1, color: '#e2e8f0' }] : data;
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }} role="img" aria-label={data.map((d) => `${d.name} ${d.value}`).join(', ')}>
      <ResponsiveContainer width="100%" height="100%">
        <PieChart>
          <Pie data={ring} dataKey="value" innerRadius="62%" outerRadius="100%" stroke="#fff" strokeWidth={2} startAngle={90} endAngle={-270}>
            {ring.map((d) => (
              <Cell key={d.name} fill={d.color} />
            ))}
          </Pie>
        </PieChart>
      </ResponsiveContainer>
      <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
        <span className="text-xl font-bold leading-none text-ink">{centerValue}</span>
        <span className="mt-1 text-[11px] text-muted">{centerLabel}</span>
      </div>
    </div>
  );
}

function CardTitle({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 px-5 pt-4">
      <h2 className="text-sm font-bold text-ink">{children}</h2>
      {action}
    </div>
  );
}

const ViewAll = ({ href }: { href: string }) => (
  <Link href={href} className="whitespace-nowrap text-xs font-semibold text-primary hover:underline">
    View All
  </Link>
);

/* ---------- Recent activity ---------- */

const ACTIVITY_ICON: Record<string, { icon: LucideIcon; tint: string }> = {
  Tenant: { icon: Hospital, tint: 'bg-primary-soft text-primary' },
  User: { icon: UserPlus, tint: 'bg-success-soft text-emerald-600' },
  Patient: { icon: UserRound, tint: 'bg-primary-soft text-primary' },
  Appointment: { icon: CalendarCheck, tint: 'bg-warning-soft text-amber-600' },
  Facility: { icon: Building2, tint: 'bg-teal-50 text-teal-600' },
  Invoice: { icon: Receipt, tint: 'bg-pink-50 text-pink-600' },
  Payment: { icon: Receipt, tint: 'bg-pink-50 text-pink-600' },
  Prescription: { icon: Pill, tint: 'bg-violet-50 text-violet-600' },
};

/* ---------- System health ---------- */

function HealthTile({ icon: Icon, label, state }: { icon: LucideIcon; label: string; state: 'up' | 'down' | 'unknown' }) {
  const dot = state === 'up' ? 'bg-success' : state === 'down' ? 'bg-danger' : 'bg-slate-300';
  const text = state === 'up' ? 'Healthy' : state === 'down' ? 'Down' : 'Not configured';
  return (
    <div className="rounded-xl border border-line p-3">
      <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-success-soft text-emerald-600">
        <Icon className="h-4 w-4" aria-hidden />
      </span>
      <p className="mt-2 text-[13px] font-semibold leading-tight text-ink">{label}</p>
      <p className="mt-1 flex items-center gap-1.5 text-[11px] text-muted">
        <span className={cn('h-2 w-2 shrink-0 rounded-full', dot)} aria-hidden />
        {text}
      </p>
    </div>
  );
}

function SystemHealth({ className }: { className?: string }) {
  const live = useQuery({ queryKey: ['health', 'live'], queryFn: () => apiRequest<{ status: string }>('health/live'), retry: false, refetchInterval: 60_000 });
  const ready = useQuery({ queryKey: ['health', 'ready'], queryFn: () => apiRequest<{ database: string }>('health/ready'), retry: false, refetchInterval: 60_000 });
  const api = live.isLoading ? 'unknown' : live.data?.status === 'ok' ? 'up' : 'down';
  const db = ready.isLoading ? 'unknown' : ready.data?.database === 'up' ? 'up' : 'down';
  const coreUp = api === 'up' && db === 'up';
  return (
    <Card className={className}>
      <CardTitle
        action={
          <span
            className={cn(
              'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2 py-1 text-[11px] font-semibold',
              coreUp ? 'bg-success-soft text-emerald-700' : 'bg-warning-soft text-amber-700',
            )}
          >
            <span className={cn('h-2 w-2 rounded-full', coreUp ? 'bg-success' : 'bg-warning')} aria-hidden />
            {coreUp ? 'Core services OK' : 'Checking'}
          </span>
        }
      >
        System Health
      </CardTitle>
      <div className="grid grid-cols-2 gap-3 p-5">
        <HealthTile icon={Server} label="API Server" state={api} />
        <HealthTile icon={Database} label="Database" state={db} />
        {/* No job runner or ABDM adapter exists yet, so these are reported as such, never as healthy. */}
        <HealthTile icon={Timer} label="Background Jobs" state="unknown" />
        <HealthTile icon={Network} label="ABDM Services" state="unknown" />
      </div>
    </Card>
  );
}

/* ---------- Page ---------- */

export function DashboardView({ userName }: { userName: string }) {
  const [days, setDays] = useState<number>(30);
  const q = useQuery({
    queryKey: ['dashboard', days],
    queryFn: ({ signal }) => apiRequest<DashboardSummary>('dashboard/summary', { query: { days }, signal }),
  });
  const s = q.data;
  const platform = s?.scope === 'platform';

  const distribution = useMemo<Slice[]>(() => {
    if (!s) return [];
    if (platform) return s.hospitalTypes.map((t, i) => ({ name: hospitalTypeLabel(t.type), value: t.count, color: PALETTE[i % PALETTE.length]! }));
    return [
      { name: 'Active', value: s.totals.activeFacilities, color: PALETTE[0]! },
      { name: 'Inactive', value: s.totals.facilities - s.totals.activeFacilities, color: PALETTE[2]! },
    ];
  }, [s, platform]);
  const distTotal = distribution.reduce((n, d) => n + d.value, 0);

  const range = useMemo(() => {
    const end = new Date();
    const start = new Date(end.getTime() - (days - 1) * 86_400_000);
    const f = (d: Date) => formatDate(d, { day: '2-digit', month: 'short', year: 'numeric' });
    return `${f(start)} - ${f(end)}`;
  }, [days]);

  // No ABDM adapter exists, so every hospital is honestly "Not configured".
  const abdmTotal = s ? s.totals.hospitals : 0;
  const abdm: Slice[] = [
    { name: 'Integrated', value: 0, color: '#10b981' },
    { name: 'In Progress', value: 0, color: '#2563eb' },
    { name: 'Not Configured', value: abdmTotal, color: '#f59e0b' },
  ];

  return (
    <div>
      <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-[22px] font-bold text-ink">Welcome Back, {userName}</h1>
          <p className="mt-1 text-sm text-muted">Here&apos;s an overview of your hospital network and system performance.</p>
        </div>
        <div className="inline-flex items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2 text-xs font-medium text-ink shadow-card">
          <CalendarDays className="h-4 w-4 text-muted" aria-hidden />
          {range}
          <ChevronDown className="h-3.5 w-3.5 text-muted" aria-hidden />
        </div>
      </div>

      {q.isError ? (
        <Card>
          <ErrorState message={(q.error as Error).message} onRetry={() => void q.refetch()} />
        </Card>
      ) : (
        <>
          <section aria-label="Key figures" className="grid gap-4 sm:grid-cols-2 2xl:grid-cols-5">
            {!s
              ? Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-[118px] rounded-2xl" />)
              : [
                  platform ? (
                    <Kpi key="h" icon={Hospital} tint="bg-primary-soft text-primary" label="Total Hospitals" value={s.totals.hospitals}>
                      <span className="text-[11px] text-muted">{formatNumber(s.totals.activeHospitals)} active</span>
                    </Kpi>
                  ) : (
                    <Kpi key="h" icon={Building2} tint="bg-primary-soft text-primary" label="Total Facilities" value={s.totals.facilities} />
                  ),
                  <Kpi key="f" icon={Building2} tint="bg-sky-50 text-sky-600" label="Active Facilities" value={s.totals.activeFacilities}>
                    <span className="text-[11px] text-muted">of {formatNumber(s.totals.facilities)} facilities</span>
                  </Kpi>,
                  <Kpi key="u" icon={Users} tint="bg-teal-50 text-teal-600" label="Total Users" value={s.totals.users}>
                    <Delta {...s.changes.users} days={s.days} />
                  </Kpi>,
                  <Kpi key="p" icon={UserRound} tint="bg-success-soft text-emerald-600" label="Total Patients" value={s.totals.patients}>
                    <Delta {...s.changes.patients} days={s.days} />
                  </Kpi>,
                  <Kpi key="a" icon={CalendarDays} tint="bg-violet-50 text-violet-600" label="Total Appointments" value={s.totals.appointments}>
                    <Delta {...s.changes.appointments} days={s.days} />
                  </Kpi>,
                ]}
          </section>

          <div className="mt-4 grid gap-4 lg:grid-cols-[minmax(0,1.7fr)_minmax(0,1.1fr)_minmax(0,1fr)]">
            {/* Registration trend */}
            <Card className="flex flex-col">
              <CardTitle
                action={
                  <Select aria-label="Date range" value={days} onChange={(e) => setDays(Number(e.target.value))} className="h-8 w-36 text-xs">
                    {RANGES.map((r) => (
                      <option key={r} value={r}>
                        Last {r} Days
                      </option>
                    ))}
                  </Select>
                }
              >
                Patient Registration Trend
              </CardTitle>
              <div className="min-h-60 flex-1 p-4" role="img" aria-label="Bar chart of patient registrations per day">
                {!s ? (
                  <Skeleton className="h-full" />
                ) : s.registrationTrend.every((d) => d.count === 0) ? (
                  <EmptyState title="No registrations in this period" />
                ) : (
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={s.registrationTrend} margin={{ top: 8, right: 8, left: -18, bottom: 0 }}>
                      <CartesianGrid vertical={false} stroke="#eef2f7" />
                      <XAxis
                        dataKey="date"
                        tickFormatter={(d: string) => formatDate(d, { day: 'numeric', month: 'short' })}
                        tick={{ fontSize: 11, fill: '#64748b' }}
                        tickLine={false}
                        axisLine={false}
                        minTickGap={28}
                      />
                      <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#64748b' }} tickLine={false} axisLine={false} />
                      <Tooltip
                        cursor={{ fill: '#f1f5f9' }}
                        labelFormatter={(d) => formatDate(String(d))}
                        formatter={(v) => [formatNumber(Number(v)), 'Registrations']}
                      />
                      <Bar dataKey="count" fill="#3b82f6" radius={[3, 3, 0, 0]} maxBarSize={14} />
                    </BarChart>
                  </ResponsiveContainer>
                )}
              </div>
            </Card>

            {/* Distribution */}
            <Card className="flex flex-col">
              <CardTitle>{platform ? 'Hospital Distribution' : 'Facility Status'}</CardTitle>
              <div className="flex flex-1 flex-col justify-center p-5">
                {!s ? (
                  <Skeleton className="h-40" />
                ) : distTotal === 0 ? (
                  <EmptyState title="Nothing to show yet" />
                ) : (
                  <div className="flex items-center gap-4">
                    <Donut data={distribution} centerValue={formatNumber(distTotal)} centerLabel={platform ? 'Hospitals' : 'Facilities'} />
                    <ul className="min-w-0 flex-1 space-y-2 text-xs">
                      {distribution.map((d) => (
                        <li key={d.name} className="flex items-center justify-between gap-3">
                          <span className="flex min-w-0 items-center gap-1.5">
                            <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: d.color }} aria-hidden />
                            <span className="truncate">{d.name}</span>
                          </span>
                          <span className="whitespace-nowrap text-muted">
                            <span className="font-semibold text-ink">{d.value}</span> ({Math.round((d.value / distTotal) * 100)}%)
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            </Card>

            {/* ABDM status */}
            <Card>
              <CardTitle action={<ViewAll href="/abdm" />}>ABDM Integration Status</CardTitle>
              <div className="space-y-4 p-5">
                {!s ? (
                  <Skeleton className="h-40" />
                ) : (
                  <>
                    <div className="flex items-center gap-4">
                      <Donut data={abdm} centerValue="0%" centerLabel="Integrated" size={104} />
                      <ul className="min-w-0 flex-1 space-y-2 text-xs">
                        {abdm.map((d) => (
                          <li key={d.name} className="flex items-center justify-between gap-2">
                            <span className="flex min-w-0 items-center gap-1.5 whitespace-nowrap">
                              <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: d.color }} aria-hidden />
                              {d.name}
                            </span>
                            <span className="font-semibold text-ink">{d.value}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                    <p className="text-xs text-muted">
                      0 of {formatNumber(abdmTotal)} {platform ? 'hospitals' : 'hospital'}. No ABDM adapter or credentials are configured yet.
                    </p>
                    <Link
                      href="/abdm"
                      className="flex h-10 items-center justify-center gap-2 rounded-lg bg-primary text-sm font-semibold text-white hover:bg-primary-dark"
                    >
                      Manage ABDM Integration <ArrowRight className="h-4 w-4" aria-hidden />
                    </Link>
                  </>
                )}
              </div>
            </Card>

            {/* Recent hospitals (platform only) */}
            {platform ? (
              <Card>
                <CardTitle action={<ViewAll href="/hospitals" />}>Recent Hospitals</CardTitle>
                <div className="overflow-x-auto px-3 pb-3 pt-2">
                  {!s ? (
                    <Skeleton className="m-2 h-40" />
                  ) : s.recentHospitals.length === 0 ? (
                    <EmptyState title="No hospitals yet" />
                  ) : (
                    <table className="w-full text-left text-[12.5px]">
                      <thead>
                        <tr className="text-[11px] uppercase tracking-wide text-muted">
                          <th scope="col" className="px-2 py-2 font-medium">Hospital name</th>
                          <th scope="col" className="px-2 py-2 font-medium">Location</th>
                          <th scope="col" className="px-2 py-2 font-medium">Patients</th>
                          <th scope="col" className="px-2 py-2 font-medium">Status</th>
                          <th scope="col" className="px-2 py-2 text-right font-medium">Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {s.recentHospitals.map((h) => (
                          <tr key={h.id} className="border-t border-line/70">
                            <td className="min-w-[150px] px-2 py-2.5">
                              <div className="flex items-center gap-2">
                                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary-soft text-primary">
                                  <Hospital className="h-4 w-4" aria-hidden />
                                </span>
                                <span className="font-medium leading-tight text-ink">{h.name}</span>
                              </div>
                            </td>
                            <td className="max-w-[130px] truncate px-2 py-2.5 text-muted" title={[h.city, h.state].filter(Boolean).join(', ')}>
                              {[h.city, h.state].filter(Boolean).join(', ') || '—'}
                            </td>
                            <td className="px-2 py-2.5">{formatNumber(h.patients)}</td>
                            <td className="px-2 py-2.5">
                              <StatusBadge status={h.status} />
                            </td>
                            <td className="px-2 py-2.5 text-right">
                              <Link href="/hospitals" aria-label={`Manage ${h.name}`} className="inline-flex rounded p-1 text-muted hover:bg-canvas">
                                <MoreHorizontal className="h-4 w-4" />
                              </Link>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              </Card>
            ) : null}

            {/* Recent activity */}
            <Card className={platform ? '' : 'lg:col-span-2'}>
              <CardTitle action={<ViewAll href="/audit-logs" />}>Recent Activity</CardTitle>
              <ul className="space-y-1 p-3">
                {!s ? (
                  <li className="p-2">
                    <Skeleton className="h-40" />
                  </li>
                ) : s.recentActivity.length === 0 ? (
                  <li>
                    <EmptyState title="No activity yet" />
                  </li>
                ) : (
                  s.recentActivity.slice(0, 5).map((a) => {
                    const meta = ACTIVITY_ICON[a.resourceType] ?? { icon: ClipboardList, tint: 'bg-slate-100 text-slate-600' };
                    return (
                      <li key={a.id} className="flex items-center gap-3 rounded-lg px-2 py-2">
                        <span className={cn('flex h-9 w-9 shrink-0 items-center justify-center rounded-lg', meta.tint)}>
                          <meta.icon className="h-4 w-4" aria-hidden />
                        </span>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-[13px] font-semibold text-ink">{activityTitle(a.action)}</p>
                          <p className="truncate text-xs text-muted">
                            {a.actor ?? 'System'} · {a.resourceType}
                          </p>
                        </div>
                        <span className="shrink-0 text-[11px] text-muted">{timeAgo(a.createdAt)}</span>
                      </li>
                    );
                  })
                )}
              </ul>
            </Card>

            <SystemHealth />
          </div>
        </>
      )}
    </div>
  );
}
