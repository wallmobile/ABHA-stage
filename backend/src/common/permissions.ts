// Centralized permission matrix: the single source of truth for RBAC.
// The seed script mirrors this into the Permission/Role/RolePermission tables.

export const ROLES = [
  'SUPER_ADMIN',
  'HOSPITAL_ADMIN',
  'DOCTOR',
  'RECEPTIONIST',
  'NURSE',
  'LAB_STAFF',
  'PHARMACIST',
  'BILLING_STAFF',
] as const;
export type RoleName = (typeof ROLES)[number];

export const PERMISSIONS = {
  // Platform
  TENANT_MANAGE: 'tenant:manage',
  TENANT_READ: 'tenant:read',
  PLATFORM_HEALTH_READ: 'platform:health:read',
  // Hospital administration
  FACILITY_READ: 'facility:read',
  FACILITY_MANAGE: 'facility:manage',
  USER_READ: 'user:read',
  USER_MANAGE: 'user:manage',
  ROLE_ASSIGN: 'role:assign',
  AUDIT_READ: 'audit:read',
  REPORT_READ: 'report:read',
  ABDM_STATUS_READ: 'abdm:status:read',
  // ABDM Milestone 1
  ABHA_READ: 'abha:read',
  ABHA_MANAGE: 'abha:manage',
  SCANSHARE_MANAGE: 'scanshare:manage',
  ABDM_COUNTER_MANAGE: 'abdm:counter:manage',
  // ABDM Milestone 3 (HIU): asking for another provider's records, and reading what came back
  HIU_REQUEST: 'abdm:hiu:request',
  HIU_READ: 'abdm:hiu:read',
  /** Platform only: mapping a facility to its HFR id decides which hospital receives shared profiles. */
  ABDM_FACILITY_LINK: 'abdm:facility:link',
  // Patients and appointments
  PATIENT_READ: 'patient:read',
  PATIENT_REGISTER: 'patient:register',
  PATIENT_UPDATE_DEMOGRAPHICS: 'patient:update-demographics',
  APPOINTMENT_READ: 'appointment:read',
  APPOINTMENT_MANAGE: 'appointment:manage',
  SCHEDULE_MANAGE: 'schedule:manage',
  QUEUE_ADVANCE: 'queue:advance',
  // Clinical
  CLINICAL_READ: 'clinical:read',
  NURSING_NOTE: 'nursing:note',
  /** Patient history and allergies (EMR). */
  HISTORY_RECORD: 'emr:history:record',
  MEDICINE_READ: 'medicine:read',
  ENCOUNTER_MANAGE: 'encounter:manage',
  VITALS_RECORD: 'vitals:record',
  DIAGNOSIS_RECORD: 'diagnosis:record',
  PRESCRIPTION_CREATE: 'prescription:create',
  LAB_ORDER_CREATE: 'lab:order:create',
  LAB_ORDER_READ: 'lab:order:read',
  LAB_RESULT_RECORD: 'lab:result:record',
  LAB_RESULT_APPROVE: 'lab:result:approve',
  /** Inpatient census: who is admitted where. No clinical content. */
  ADMISSION_READ: 'admission:read',
  /** Admit, transfer (ward, bed, attending doctor) and cancel an admission recorded in error. */
  ADMISSION_MANAGE: 'admission:manage',
  /** Write, finalise (discharge) and amend discharge summaries. */
  DISCHARGE_WRITE: 'discharge:write',
  // Pharmacy
  PRESCRIPTION_READ: 'prescription:read',
  INVENTORY_MANAGE: 'inventory:manage',
  DISPENSE: 'pharmacy:dispense',
  // Billing
  INVOICE_MANAGE: 'invoice:manage',
  PAYMENT_RECORD: 'payment:record',
  REFUND_REQUEST: 'refund:request',
  REFUND_APPROVE: 'refund:approve',
} as const;
export type PermissionKey = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];

const P = PERMISSIONS;

export const ROLE_PERMISSIONS: Record<RoleName, PermissionKey[]> = {
  SUPER_ADMIN: [P.TENANT_MANAGE, P.TENANT_READ, P.PLATFORM_HEALTH_READ, P.USER_READ, P.USER_MANAGE, P.AUDIT_READ, P.FACILITY_READ, P.FACILITY_MANAGE, P.ABDM_FACILITY_LINK],
  HOSPITAL_ADMIN: [
    P.FACILITY_READ, P.FACILITY_MANAGE, P.USER_READ, P.USER_MANAGE, P.ROLE_ASSIGN, P.AUDIT_READ,
    P.REPORT_READ, P.ABDM_STATUS_READ, P.APPOINTMENT_READ, P.PATIENT_READ, P.SCHEDULE_MANAGE,
    P.REFUND_APPROVE, P.ABHA_READ, P.ABDM_COUNTER_MANAGE, P.ADMISSION_READ,
  ],
  DOCTOR: [
    P.PATIENT_READ, P.APPOINTMENT_READ, P.QUEUE_ADVANCE, P.CLINICAL_READ, P.MEDICINE_READ, P.ENCOUNTER_MANAGE, P.VITALS_RECORD, P.DIAGNOSIS_RECORD, P.HISTORY_RECORD,
    P.PRESCRIPTION_CREATE, P.LAB_ORDER_CREATE, P.LAB_ORDER_READ, P.ABHA_READ,
    P.ADMISSION_READ, P.ADMISSION_MANAGE, P.DISCHARGE_WRITE, P.HIU_REQUEST, P.HIU_READ,
  ],
  RECEPTIONIST: [P.PATIENT_READ, P.PATIENT_REGISTER, P.PATIENT_UPDATE_DEMOGRAPHICS, P.APPOINTMENT_READ, P.APPOINTMENT_MANAGE, P.ABHA_READ, P.ABHA_MANAGE, P.SCANSHARE_MANAGE, P.ADMISSION_READ, P.ADMISSION_MANAGE],
  NURSE: [P.PATIENT_READ, P.APPOINTMENT_READ, P.CLINICAL_READ, P.VITALS_RECORD, P.NURSING_NOTE, P.ABHA_READ, P.HISTORY_RECORD, P.ADMISSION_READ, P.ADMISSION_MANAGE],
  LAB_STAFF: [P.LAB_ORDER_READ, P.LAB_RESULT_RECORD, P.LAB_RESULT_APPROVE],
  PHARMACIST: [P.PRESCRIPTION_READ, P.MEDICINE_READ, P.INVENTORY_MANAGE, P.DISPENSE],
  BILLING_STAFF: [P.PATIENT_READ, P.INVOICE_MANAGE, P.PAYMENT_RECORD, P.REFUND_REQUEST, P.REFUND_APPROVE],
};

/** Roles a given role may assign to others. Nobody can assign SUPER_ADMIN via the API. */
export const ASSIGNABLE_ROLES: Record<RoleName, RoleName[]> = {
  SUPER_ADMIN: ['HOSPITAL_ADMIN'],
  HOSPITAL_ADMIN: ['HOSPITAL_ADMIN', 'DOCTOR', 'RECEPTIONIST', 'NURSE', 'LAB_STAFF', 'PHARMACIST', 'BILLING_STAFF'],
  DOCTOR: [],
  RECEPTIONIST: [],
  NURSE: [],
  LAB_STAFF: [],
  PHARMACIST: [],
  BILLING_STAFF: [],
};
