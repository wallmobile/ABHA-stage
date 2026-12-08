'use client';

import { useQuery } from '@tanstack/react-query';
import { Download } from 'lucide-react';
import { useState } from 'react';
import { Bar, BarChart, CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Card, CardHeader, PageHeader } from '@/components/ui/card';
import { Select } from '@/components/ui/form';
import { ErrorState, Skeleton } from '@/components/ui/states';
import { apiRequest } from '@/lib/client-api';
import { formatDate, formatMoney, formatNumber } from '@/lib/format';
import type { ReportSummary } from '@/lib/types';

const RANGES = [7, 30, 90] as const;
const label = (s: string) => s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, ' ');

function Stat({ title, value, hint }: { title: string; value: string; hint?: string }) {
  return (
    <Card className="p-4">
      <p className="text-xs text-muted">{title}</p>
      <p className="mt-1 text-2xl font-bold text-ink">{value}</p>
      {hint ? <p className="mt-1 text-[11px] text-muted">{hint}</p> : null}
    </Card>
  );
}

function Breakdown({ title, rows }: { title: string; rows: { status: string; count: number }[] }) {
  const total = rows.reduce((n, r) => n + r.count, 0);
  return (
    <Card>
      <CardHeader title={title} action={<span className="text-xs text-muted">{formatNumber(total)} total</span>} />
      <ul className="space-y-2 px-5 pb-5 pt-3">
        {rows.length === 0 ? <li className="text-sm text-muted">No records in this period.</li> : null}
        {rows.map((r) => (
          <li key={r.status} className="text-sm">
            <div className="flex justify-between">
              <span>{label(r.status)}</span>
              <span className="font-medium">{formatNumber(r.count)}</span>
            </div>
            <div className="mt-1 h-1.5 rounded-full bg-canvas">
              <div className="h-1.5 rounded-full bg-primary" style={{ width: `${total ? (r.count / total) * 100 : 0}%` }} />
            </div>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function exportCsv(s: ReportSummary) {
  const rows: (string | number)[][] = [['date', 'appointments', 'collected_inr']];
  for (const d of s.daily) rows.push([d.date, d.appointments, (d.collected / 100).toFixed(2)]);
  const blob = new Blob([rows.map((r) => r.join(',')).join('\n')], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `report-last-${s.days}-days.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
}

export function ReportsView() {
  const [days, setDays] = useState<number>(30);
  const q = useQuery({
    queryKey: ['reports', days],
    queryFn: ({ signal }) => apiRequest<ReportSummary>('reports/summary', { query: { days }, signal }),
  });
  const s = q.data;
  const axis = { fontSize: 11, fill: '#64748b' };

  return (
    <div>
      <PageHeader
        title="Reports & Analytics"
        description="Operational and financial reporting."
        actions={
          <>
            <Select aria-label="Period" value={days} onChange={(e) => setDays(Number(e.target.value))} className="w-40">
              {RANGES.map((r) => (
                <option key={r} value={r}>
                  Last {r} days
                </option>
              ))}
            </Select>
            <button
              type="button"
              disabled={!s}
              onClick={() => s && exportCsv(s)}
              className="inline-flex h-10 items-center gap-2 rounded-lg border border-line bg-surface px-3 text-sm font-medium hover:bg-canvas disabled:opacity-50"
            >
              <Download className="h-4 w-4" aria-hidden /> Export CSV
            </button>
          </>
        }
      />

      {q.isError ? (
        <ErrorState message="Could not load reports." onRetry={() => q.refetch()} />
      ) : !s ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-24" />
          ))}
        </div>
      ) : (
        <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Stat
              title="Invoiced"
              value={formatMoney(s.billing.invoiced)}
              hint={`${s.billing.invoices.filter((r) => r.status !== 'CANCELLED').reduce((n, r) => n + r.count, 0)} invoices${
                s.billing.cancelled.count ? `, ${s.billing.cancelled.count} cancelled (${formatMoney(s.billing.cancelled.total)}) not counted` : ''
              }`}
            />
            <Stat title="Collected" value={formatMoney(s.billing.collected)} hint={`${s.billing.payments} payments`} />
            <Stat title="Outstanding" value={formatMoney(s.billing.outstanding)} />
            <Stat title="Refunded" value={formatMoney(s.billing.refunded)} />
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader title="Appointments per day" />
              <div className="h-64 px-3 pb-4 pt-2">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={s.daily}>
                    <CartesianGrid strokeDasharray="3 3" vertical={false} />
                    <XAxis dataKey="date" tick={axis} tickFormatter={(d: string) => formatDate(d, { day: '2-digit', month: 'short' })} minTickGap={24} />
                    <YAxis tick={axis} allowDecimals={false} width={32} />
                    <Tooltip />
                    <Bar dataKey="appointments" name="Appointments" fill="#2563eb" radius={[3, 3, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </Card>
            <Card>
              <CardHeader title="Collections per day (₹)" />
              <div className="h-64 px-3 pb-4 pt-2">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={s.daily.map((d) => ({ ...d, rupees: d.collected / 100 }))}>
                    <CartesianGrid strokeDasharray="3 3" vertical={false} />
                    <XAxis dataKey="date" tick={axis} tickFormatter={(d: string) => formatDate(d, { day: '2-digit', month: 'short' })} minTickGap={24} />
                    <YAxis tick={axis} width={48} />
                    <Tooltip />
                    <Line dataKey="rupees" name="Collected" stroke="#14b8a6" strokeWidth={2} dot={false} />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </Card>
          </div>

          <div className="grid gap-4 lg:grid-cols-3">
            <Breakdown title="Appointments by status" rows={s.appointments} />
            <Breakdown title="Laboratory orders by status" rows={s.laboratory} />
            <Card>
              <CardHeader title="Pharmacy inventory" />
              <dl className="space-y-3 px-5 pb-5 pt-3 text-sm">
                <div className="flex justify-between">
                  <dt>Batches expiring in 30 days</dt>
                  <dd className="font-medium">{formatNumber(s.inventory.batchesExpiringIn30Days)}</dd>
                </div>
                <div className="flex justify-between">
                  <dt>Expired batches with stock</dt>
                  <dd className="font-medium">{formatNumber(s.inventory.batchesExpired)}</dd>
                </div>
              </dl>
            </Card>
          </div>
        </div>
      )}
    </div>
  );
}
