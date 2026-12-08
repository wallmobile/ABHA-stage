import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';

export type Tone = 'success' | 'warning' | 'danger' | 'info' | 'neutral';

const TONES: Record<Tone, string> = {
  success: 'bg-success-soft text-emerald-800',
  warning: 'bg-warning-soft text-amber-800',
  danger: 'bg-danger-soft text-red-800',
  info: 'bg-primary-soft text-blue-800',
  neutral: 'bg-slate-100 text-slate-700',
};

export function Badge({ tone = 'neutral', children, className }: { tone?: Tone; children: ReactNode; className?: string }) {
  return (
    <span className={cn('inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium', TONES[tone], className)}>
      {children}
    </span>
  );
}

const STATUS_TONE: Record<string, Tone> = {
  ACTIVE: 'success', PAID: 'success', COMPLETED: 'success', APPROVED: 'success', DISPENSED: 'success',
  BOOKED: 'info', ISSUED: 'info', ORDERED: 'info', IN_CONSULTATION: 'info', IN_PROCESS: 'info',
  CHECKED_IN: 'warning', PARTIALLY_PAID: 'warning', PARTIALLY_DISPENSED: 'warning', SAMPLE_COLLECTED: 'warning',
  RESULT_ENTERED: 'warning', DRAFT: 'neutral',
  SUSPENDED: 'danger', CANCELLED: 'neutral', NO_SHOW: 'danger', INACTIVE: 'danger',
};

/** Maps a backend status code to a coloured pill with a readable label. */
export function StatusBadge({ status, label }: { status: string; label?: string }) {
  const text = label ?? status.toLowerCase().replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
  return <Badge tone={STATUS_TONE[status] ?? 'neutral'}>{text}</Badge>;
}
