import { dayOfWeekOf, fromLocal, localParts } from '../common/local-time';

export interface ScheduleEntry {
  dayOfWeek: number;
  startMinute: number;
  endMinute: number;
  slotMinutes: number;
}

export interface Slot {
  startsAt: Date;
  endsAt: Date;
}

/** All bookable slots on a facility-local date. A slot must fit entirely inside its schedule window. */
export function generateSlots(entries: ScheduleEntry[], date: string, tz: string): Slot[] {
  const dow = dayOfWeekOf(date);
  const slots: Slot[] = [];
  for (const e of entries.filter((x) => x.dayOfWeek === dow)) {
    for (let m = e.startMinute; m + e.slotMinutes <= e.endMinute; m += e.slotMinutes) {
      slots.push({ startsAt: fromLocal(date, m, tz), endsAt: fromLocal(date, m + e.slotMinutes, tz) });
    }
  }
  return slots.sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
}

/**
 * Returns the slot an instant corresponds to, or null if the instant is not exactly on a schedule slot boundary.
 * Grid alignment is what lets the database enforce "no double booking" with a plain unique index.
 */
export function matchSlot(entries: ScheduleEntry[], startsAt: Date, tz: string): (Slot & { visitDate: string }) | null {
  if (startsAt.getTime() % 60_000 !== 0) return null;
  const lp = localParts(startsAt, tz);
  for (const e of entries) {
    if (e.dayOfWeek !== lp.dayOfWeek) continue;
    const offset = lp.minuteOfDay - e.startMinute;
    if (offset < 0 || offset % e.slotMinutes !== 0) continue;
    if (lp.minuteOfDay + e.slotMinutes > e.endMinute) continue;
    return { startsAt, endsAt: new Date(startsAt.getTime() + e.slotMinutes * 60_000), visitDate: lp.date };
  }
  return null;
}

export function parseHHMM(v: string): number | null {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(v);
  return m ? Number(m[1]) * 60 + Number(m[2]) : v === '24:00' ? 1440 : null;
}

export function hasOverlap(entries: Pick<ScheduleEntry, 'dayOfWeek' | 'startMinute' | 'endMinute'>[]): boolean {
  const sorted = [...entries].sort((a, b) => a.dayOfWeek - b.dayOfWeek || a.startMinute - b.startMinute);
  return sorted.some((e, i) => i > 0 && sorted[i - 1].dayOfWeek === e.dayOfWeek && sorted[i - 1].endMinute > e.startMinute);
}

/** Legal status transitions. Anything not listed is rejected, so finalized states can't be silently reopened. */
export const TRANSITIONS: Record<string, string[]> = {
  BOOKED: ['CHECKED_IN', 'CANCELLED', 'NO_SHOW'],
  CHECKED_IN: ['IN_CONSULTATION', 'CANCELLED'],
  IN_CONSULTATION: ['COMPLETED'],
  COMPLETED: [],
  CANCELLED: [],
  NO_SHOW: [],
};
