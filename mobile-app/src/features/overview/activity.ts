const TITLES: Record<string, string> = {
  'tenant.create': 'Hospital registered',
  'tenant.update': 'Hospital updated',
  'user.create': 'User added',
  'user.update': 'User updated',
  'facility.create': 'Facility added',
  'facility.update': 'Facility updated',
  'patient.register': 'Patient registered',
  'patient.update': 'Patient updated',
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
};

const DETAILS: Record<string, string> = {
  'appointment.book': 'New appointment',
  'appointment.reschedule': 'Appointment time changed',
  'appointment.cancel': 'Appointment cancelled',
  'patient.register': 'New patient record',
  'patient.update': 'Patient details changed',
  'user.create': 'New staff account',
  'facility.create': 'New facility',
  'encounter.complete': 'Consultation closed',
  'lab.order': 'New lab order',
  'prescription.create': 'New prescription',
  'pharmacy.dispense': 'Prescription dispensed',
  'invoice.create': 'New invoice',
  'payment.record': 'Payment received',
};

const humanize = (action: string) => {
  const s = action.replace(/[._]/g, ' ').trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
};

export const activityTitle = (action: string) => TITLES[action] ?? humanize(action);
export const activityDetail = (action: string, resourceType: string) => DETAILS[action] ?? resourceType;

export function timeAgo(iso: string, now = Date.now()): string {
  const m = Math.max(0, Math.round((now - new Date(iso).getTime()) / 60000));
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} hr ago`;
  return `${Math.round(h / 24)} d ago`;
}
