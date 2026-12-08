const NUMBER = new Intl.NumberFormat('en-IN');

export const formatNumber = (n: number) => NUMBER.format(n);

/** All money crosses the API as integer paise. */
export function formatMoney(paise: number): string {
  const sign = paise < 0 ? '-' : '';
  const abs = Math.abs(paise);
  return `${sign}₹${NUMBER.format(Math.floor(abs / 100))}.${String(abs % 100).padStart(2, '0')}`;
}

export function formatDate(iso: string | Date, opts: Intl.DateTimeFormatOptions = { day: '2-digit', month: 'short', year: 'numeric' }) {
  return new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', ...opts }).format(new Date(iso)).replace('Sept', 'Sep');
}

export const formatDateTime = (iso: string | Date) =>
  formatDate(iso, { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true });

export function timeAgo(iso: string | Date, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (s < 60) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min${m === 1 ? '' : 's'} ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} hour${h === 1 ? '' : 's'} ago`;
  const d = Math.round(h / 24);
  return `${d} day${d === 1 ? '' : 's'} ago`;
}

/** "auth.login" -> "Auth login"; "tenant.suspended" -> "Tenant suspended". */
export const humanizeAction = (action: string) => {
  const s = action.replace(/[._]/g, ' ').trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
};

/** Percentage change between two period counts; null when there is no baseline to compare with. */
export function percentChange(current: number, previous: number): number | null {
  if (previous === 0) return null;
  return Math.round(((current - previous) / previous) * 100);
}

export const ROLE_LABELS: Record<string, string> = {
  SUPER_ADMIN: 'Super Admin',
  HOSPITAL_ADMIN: 'Hospital Admin',
  DOCTOR: 'Doctor',
  RECEPTIONIST: 'Receptionist',
  NURSE: 'Nurse',
  LAB_STAFF: 'Laboratory Staff',
  PHARMACIST: 'Pharmacist',
  BILLING_STAFF: 'Billing Staff',
};

export const HOSPITAL_TYPE_LABELS: Record<string, string> = {
  CLINIC: 'Clinic',
  HOSPITAL: 'Hospital',
  NURSING_HOME: 'Nursing home',
  DIAGNOSTIC: 'Diagnostic centre',
};

export const hospitalTypeLabel = (t: string | null | undefined) => (t ? (HOSPITAL_TYPE_LABELS[t] ?? t) : 'Not specified');

const ACTIVITY_TITLES: Record<string, string> = {
  'tenant.create': 'New hospital registered',
  'tenant.update': 'Hospital details updated',
  'tenant.suspended': 'Hospital suspended',
  'tenant.active': 'Hospital reactivated',
  'user.create': 'User added',
  'user.update': 'User updated',
  'facility.create': 'Facility added',
  'facility.update': 'Facility updated',
  'patient.register': 'New patient registered',
  'patient.update': 'Patient details updated',
  'appointment.book': 'Appointment booked',
  'appointment.reschedule': 'Appointment rescheduled',
  'appointment.cancel': 'Appointment cancelled',
  'encounter.start': 'Consultation started',
  'encounter.complete': 'Consultation completed',
  'lab.order': 'Lab test ordered',
  'prescription.create': 'Prescription issued',
  'pharmacy.dispense': 'Medicines dispensed',
  'invoice.create': 'Invoice created',
  'invoice.issue': 'Invoice issued',
  'payment.record': 'Payment recorded',
  'refund.request': 'Refund requested',
  'refund.approve': 'Refund approved',
  'schedule.replace': 'Doctor schedule updated',
};

/** Friendly feed title for an audit action; falls back to a readable form of the action code. */
export const activityTitle = (action: string) => ACTIVITY_TITLES[action] ?? humanizeAction(action);
