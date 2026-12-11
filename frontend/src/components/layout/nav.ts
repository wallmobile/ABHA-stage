import {
  Activity, BedDouble, Building2, CalendarDays, ClipboardList, FlaskConical, Hospital, LayoutDashboard, LineChart, Pill,
  FileDown, IdCard, QrCode, Receipt, ScrollText, Settings, ShieldCheck, Users, UserRound, type LucideIcon,
} from 'lucide-react';

export interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
  /** Shown if the user holds ANY of these permissions. Empty = every signed-in user. */
  anyOf: string[];
  /** Platform (tenant-less) users only / tenant users only. */
  scope?: 'platform' | 'tenant';
}

// Hiding an item is a convenience only: the API enforces the same permissions on every call.
export const NAV: NavItem[] = [
  { href: '/dashboard', label: 'Dashboard', icon: LayoutDashboard, anyOf: [] },
  { href: '/hospitals', label: 'Hospitals', icon: Hospital, anyOf: ['tenant:read'] },
  { href: '/facilities', label: 'Facilities', icon: Building2, anyOf: ['facility:read'] },
  { href: '/users', label: 'Users & Staff', icon: Users, anyOf: ['user:read'] },
  { href: '/patients', label: 'Patients', icon: UserRound, anyOf: ['patient:read'], scope: 'tenant' },
  { href: '/appointments', label: 'Appointments', icon: CalendarDays, anyOf: ['appointment:read'], scope: 'tenant' },
  { href: '/abha', label: 'ABHA', icon: IdCard, anyOf: ['abha:manage'], scope: 'tenant' },
  { href: '/scan-share', label: 'Scan and Share', icon: QrCode, anyOf: ['scanshare:manage', 'abdm:counter:manage'], scope: 'tenant' },
  { href: '/clinical', label: 'Clinical Records', icon: ClipboardList, anyOf: ['clinical:read'], scope: 'tenant' },
  { href: '/admissions', label: 'Admissions', icon: BedDouble, anyOf: ['admission:read'], scope: 'tenant' },
  { href: '/laboratory', label: 'Laboratory', icon: FlaskConical, anyOf: ['lab:order:read'], scope: 'tenant' },
  { href: '/pharmacy', label: 'Pharmacy', icon: Pill, anyOf: ['prescription:read', 'inventory:manage'], scope: 'tenant' },
  { href: '/billing', label: 'Billing & Finance', icon: Receipt, anyOf: ['invoice:manage', 'refund:approve'], scope: 'tenant' },
  { href: '/abdm/records', label: 'Records from others', icon: FileDown, anyOf: ['abdm:hiu:read', 'abdm:hiu:request'], scope: 'tenant' },
  { href: '/abdm', label: 'ABDM Integration', icon: ShieldCheck, anyOf: ['abdm:status:read', 'tenant:read'] },
  { href: '/reports', label: 'Reports & Analytics', icon: LineChart, anyOf: ['report:read', 'tenant:read'] },
  { href: '/audit-logs', label: 'Audit Logs', icon: ScrollText, anyOf: ['audit:read'] },
  { href: '/settings', label: 'Settings', icon: Settings, anyOf: [] },
];

export const BRAND = {
  name: process.env.NEXT_PUBLIC_BRAND_NAME ?? 'MediCare+',
  tagline: process.env.NEXT_PUBLIC_BRAND_TAGLINE ?? 'Hospital Management',
  icon: Activity,
};

export function visibleNav(permissions: string[], isPlatform: boolean): NavItem[] {
  return NAV.filter((i) => {
    if (i.scope === 'tenant' && isPlatform) return false;
    if (i.scope === 'platform' && !isPlatform) return false;
    return i.anyOf.length === 0 || i.anyOf.some((p) => permissions.includes(p));
  });
}
