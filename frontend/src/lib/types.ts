// Response shapes of the backend API, as consumed by the admin portal.

export type HospitalType = 'CLINIC' | 'HOSPITAL' | 'NURSING_HOME' | 'DIAGNOSTIC';

export interface Tenant {
  id: string;
  name: string;
  code: string;
  status: 'ACTIVE' | 'SUSPENDED';
  createdAt: string;
  type: HospitalType | null;
  registrationNumber: string | null;
  email: string | null;
  phone: string | null;
  address: string | null;
  city: string | null;
  state: string | null;
  pincode: string | null;
}

export interface Facility {
  id: string;
  tenantId: string;
  name: string;
  code: string;
  address: string | null;
  timezone: string;
  isActive: boolean;
  createdAt: string;
}

export interface StaffUser {
  id: string;
  tenantId: string | null;
  email: string;
  fullName: string;
  isActive: boolean;
  lastLoginAt: string | null;
  createdAt: string;
  roles: string[];
  facilities: string[];
}

export interface Patient {
  id: string;
  uhid: string;
  fullName: string;
  dateOfBirth: string;
  gender: string;
  phone?: string | null;
  createdAt: string;
}

export interface Appointment {
  id: string;
  startsAt: string;
  status: 'BOOKED' | 'CHECKED_IN' | 'IN_CONSULTATION' | 'COMPLETED' | 'CANCELLED' | 'NO_SHOW';
  tokenNumber: number | null;
  facilityId: string;
  patient: { id: string; uhid: string; fullName: string };
  doctor: { id: string; fullName: string };
}

export interface AuditRow {
  id: string;
  action: string;
  resourceType: string;
  resourceId: string | null;
  correlationId: string | null;
  createdAt: string;
  user: { fullName: string; email: string } | null;
}

export interface DashboardSummary {
  scope: 'platform' | 'tenant';
  days: number;
  generatedAt: string;
  totals: {
    hospitals: number;
    activeHospitals: number;
    facilities: number;
    activeFacilities: number;
    users: number;
    patients: number;
    appointments: number;
  };
  changes: Record<'patients' | 'appointments' | 'users', { current: number; previous: number }>;
  registrationTrend: { date: string; count: number }[];
  hospitalStatus: { active: number; suspended: number };
  hospitalTypes: { type: HospitalType | null; count: number }[];
  recentHospitals: {
    id: string;
    name: string;
    code: string;
    status: 'ACTIVE' | 'SUSPENDED';
    createdAt: string;
    city: string | null;
    state: string | null;
    type: HospitalType | null;
    facilities: number;
    users: number;
    patients: number;
  }[];
  recentActivity: {
    id: string;
    action: string;
    resourceType: string;
    resourceId: string | null;
    actor: string | null;
    createdAt: string;
  }[];
}

export interface LabOrder {
  id: string;
  testName: string;
  category?: 'LABORATORY' | 'IMAGING' | 'OTHER';
  priority: 'ROUTINE' | 'URGENT' | 'STAT';
  status: string;
  createdAt: string;
  encounter: { patient: { uhid: string; fullName: string } };
}

export interface Prescription {
  id: string;
  status: string;
  createdAt: string;
  version?: number;
  encounter: { patient: { uhid: string; fullName: string } };
  items: { id: string; medicineName: string; remainingQuantity: number }[];
}

export interface LowStockItem {
  id: string;
  name: string;
  strength: string;
  onHand: number;
  reorderLevel: number;
}

export interface Invoice {
  id: string;
  number: string | null;
  status: string;
  total: number;
  balance: number;
  createdAt: string;
}

export const ROLES = [
  'HOSPITAL_ADMIN', 'DOCTOR', 'RECEPTIONIST', 'NURSE', 'LAB_STAFF', 'PHARMACIST', 'BILLING_STAFF',
] as const;

export interface ReportSummary {
  scope: 'platform' | 'tenant';
  days: number;
  generatedAt: string;
  appointments: { status: string; count: number }[];
  laboratory: { status: string; count: number }[];
  billing: {
    invoices: { status: string; count: number; total: number }[];
    invoiced: number;
    collected: number;
    payments: number;
    refunded: number;
    outstanding: number;
    /** Excluded from invoiced and outstanding. */
    cancelled: { count: number; total: number };
  };
  inventory: { batchesExpiringIn30Days: number; batchesExpired: number };
  daily: { date: string; appointments: number; collected: number }[];
}
