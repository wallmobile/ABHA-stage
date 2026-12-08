import {
  Bell, BarChart3, Building2, CalendarDays, ChevronDown, CircleHelp, FlaskConical, Headset, Home, LogOut, Pill,
  Receipt, Search, Settings, ShieldPlus, Users, UsersRound, UserRound, type LucideIcon,
} from 'lucide-react';
import { usePathname, useRouter } from 'expo-router';
import { useState, type ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useAuth } from '../../features/auth/AuthContext';
import { useWideWeb } from './useWideWeb';

const ADMIN_URL = process.env.EXPO_PUBLIC_ADMIN_URL ?? 'http://localhost:3001';

interface Item {
  label: string;
  icon: LucideIcon;
  /** In-app route, or a path on the admin portal when `external` is set. */
  href: string;
  external?: boolean;
  anyOf?: string[];
  /** Also needs an assigned facility. */
  needsFacility?: boolean;
}

// Items without an in-app screen open the matching page of the admin portal instead of being dead links.
const ITEMS: Item[] = [
  { label: 'Overview', icon: Home, href: '/' },
  { label: 'Patients', icon: UserRound, href: '/patients', anyOf: ['patient:read'] },
  { label: 'Appointments', icon: CalendarDays, href: '/appointments', anyOf: ['appointment:read'], needsFacility: true },
  { label: 'OPD Queue', icon: UsersRound, href: '/queue', anyOf: ['appointment:read'], needsFacility: true },
  { label: 'Laboratory', icon: FlaskConical, href: '/lab', anyOf: ['lab:result:record'], needsFacility: true },
  { label: 'Pharmacy', icon: Pill, href: '/pharmacy', anyOf: ['prescription:read'], needsFacility: true },
  { label: 'Billing', icon: Receipt, href: '/billing', anyOf: ['invoice:manage'], needsFacility: true },
  { label: 'Staff', icon: Users, href: '/users', external: true, anyOf: ['user:read'] },
  { label: 'Facilities', icon: Building2, href: '/facilities', external: true, anyOf: ['facility:read'] },
  { label: 'Reports', icon: BarChart3, href: '/reports', external: true, anyOf: ['report:read'] },
  { label: 'ABDM / ABHA Integration', icon: ShieldPlus, href: '/abdm', external: true, anyOf: ['abdm:status:read'] },
  { label: 'Settings', icon: Settings, href: '/settings', external: true },
];

const ROLE_TITLE: Record<string, string> = {
  SUPER_ADMIN: 'Platform Admin',
  HOSPITAL_ADMIN: 'Admin',
  DOCTOR: 'Doctor',
  RECEPTIONIST: 'Receptionist',
  NURSE: 'Nurse',
  LAB_STAFF: 'Lab Staff',
  PHARMACIST: 'Pharmacist',
  BILLING_STAFF: 'Billing Staff',
};

const initials = (name: string) =>
  name.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]!.toUpperCase()).join('');

const gradient = (css: string) => ({ backgroundImage: css }) as object;

export function openAdmin(path: string) {
  window.open(`${ADMIN_URL}${path}`, '_blank', 'noopener,noreferrer');
}

function Logo() {
  return (
    <View style={styles.logoRow}>
      <View style={styles.cross} accessibilityRole="image" accessibilityLabel="Hospital Platform logo">
        <View style={[styles.crossBar, { width: 30, height: 10 }]} />
        <View style={[styles.crossBar, { width: 10, height: 30, position: 'absolute' }]} />
      </View>
      <View>
        <Text style={styles.logoTitle}>Hospital</Text>
        <Text style={styles.logoSub}>Platform</Text>
      </View>
    </View>
  );
}

export function WebShell({ children }: { children: ReactNode }) {
  const wide = useWideWeb();
  const { status, me, can, facility, signOut } = useAuth();
  const router = useRouter();
  const pathname = usePathname();
  const [menu, setMenu] = useState(false);
  const [search, setSearch] = useState('');

  if (!wide || status !== 'signedIn' || !me) return <>{children}</>;

  const items = ITEMS.filter(
    (i) => (!i.anyOf || i.anyOf.some((p) => can(p))) && (!i.needsFacility || !!facility),
  );
  const role = ROLE_TITLE[me.roles[0] ?? ''] ?? me.roles[0] ?? '';

  const go = (i: Item) => (i.external ? openAdmin(i.href) : router.push(i.href as never));

  return (
    <View style={styles.root}>
      <View style={[styles.sidebar, gradient('linear-gradient(180deg, #123A78 0%, #0B2551 55%, #091B3D 100%)')]}>
        <View style={{ paddingHorizontal: 24, paddingTop: 22, paddingBottom: 18 }}>
          <Logo />
        </View>
        <ScrollView contentContainerStyle={{ paddingHorizontal: 14, gap: 6 }}>
          {items.map((i) => {
            const active = !i.external && (i.href === '/' ? pathname === '/' : pathname.startsWith(i.href));
            return (
              <Pressable
                key={i.label}
                accessibilityRole="link"
                accessibilityState={{ selected: active }}
                onPress={() => go(i)}
                style={[styles.navItem, active && styles.navActive, active ? gradient('linear-gradient(90deg,#2563EB,#1D4ED8)') : null]}
              >
                <i.icon size={24} color={active ? '#FFFFFF' : '#C9D7F0'} strokeWidth={1.9} aria-hidden />
                <Text style={[styles.navLabel, active && { color: '#FFFFFF', fontWeight: '600' }]}>{i.label}</Text>
              </Pressable>
            );
          })}
        </ScrollView>
        <View style={styles.sideFooter}>
          {/* No support desk or help centre is connected yet, so these are shown disabled rather than linking nowhere. */}
          {[
            { label: 'Support', icon: Headset },
            { label: 'Help & Support', icon: CircleHelp },
          ].map((f) => (
            <View key={f.label} accessibilityState={{ disabled: true }} style={[styles.navItem, { opacity: 0.55 }]}>
              <f.icon size={24} color="#C9D7F0" strokeWidth={1.9} aria-hidden />
              <Text style={styles.navLabel}>{f.label}</Text>
            </View>
          ))}
        </View>
      </View>

      <View style={styles.main}>
        <View style={styles.header}>
          <View style={styles.search}>
            <Search size={20} color="#64748B" aria-hidden />
            <TextInput
              accessibilityLabel="Search patients"
              placeholder="Search patients, appointments, staff, etc..."
              placeholderTextColor="#6B7A90"
              value={search}
              onChangeText={setSearch}
              onSubmitEditing={() => {
                if (can('patient:read')) router.push({ pathname: '/patients', params: { q: search.trim() } } as never);
              }}
              style={[styles.searchInput, { outlineStyle: 'none' } as object]}
            />
          </View>
          <View style={{ flex: 1 }} />
          {/* No notification service exists yet, so no unread dot is drawn. */}
          <Pressable accessibilityLabel="Notifications (none available)" style={styles.bell}>
            <Bell size={26} color="#0B1F3A" aria-hidden />
          </Pressable>
          <View style={styles.divider} />
          <Pressable accessibilityRole="button" accessibilityState={{ expanded: menu }} onPress={() => setMenu((m) => !m)} style={styles.user}>
            <View style={styles.avatar}>
              <Text style={styles.avatarText}>{initials(me.fullName)}</Text>
            </View>
            <View>
              <Text style={styles.userName}>{me.fullName}</Text>
              <Text style={styles.userRole}>{role}</Text>
            </View>
            <ChevronDown size={20} color="#0B1F3A" aria-hidden />
          </Pressable>
          {menu ? (
            <View style={styles.menu}>
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  setMenu(false);
                  void signOut();
                }}
                style={styles.menuItem}
              >
                <LogOut size={18} color="#CF222E" aria-hidden />
                <Text style={{ color: '#CF222E', fontSize: 15 }}>Sign out</Text>
              </Pressable>
            </View>
          ) : null}
        </View>

        <View style={{ flex: 1 }}>{children}</View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, flexDirection: 'row', backgroundColor: '#F2F6FC' },
  sidebar: { width: 266, backgroundColor: '#0B2551' },
  logoRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  cross: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  crossBar: { backgroundColor: '#3DD6C6', borderRadius: 3 },
  logoTitle: { color: '#FFFFFF', fontSize: 24, fontWeight: '700', lineHeight: 26 },
  logoSub: { color: '#DCE8FB', fontSize: 20, lineHeight: 22 },
  navItem: { flexDirection: 'row', alignItems: 'center', gap: 16, minHeight: 54, paddingHorizontal: 18, borderRadius: 14 },
  navActive: { backgroundColor: '#1F5FD9' },
  navLabel: { color: '#E3ECFB', fontSize: 17, flexShrink: 1 },
  sideFooter: { borderTopWidth: 1, borderTopColor: 'rgba(255,255,255,0.12)', margin: 14, paddingTop: 12, gap: 4 },
  main: { flex: 1, minWidth: 0 },
  header: {
    height: 86,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 40,
    backgroundColor: '#FFFFFF',
    borderBottomWidth: 1,
    borderBottomColor: '#E6ECF5',
    zIndex: 10,
  },
  search: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    width: '100%',
    maxWidth: 620,
    height: 52,
    paddingHorizontal: 16,
    backgroundColor: '#F4F7FC',
    borderWidth: 1,
    borderColor: '#DDE5F1',
    borderRadius: 10,
  },
  searchInput: { flex: 1, fontSize: 17, color: '#0B1F3A' },
  bell: { padding: 10 },
  divider: { width: 1, height: 46, backgroundColor: '#E1E8F2', marginHorizontal: 18 },
  user: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  avatar: { width: 52, height: 52, borderRadius: 26, backgroundColor: '#DCE8FB', alignItems: 'center', justifyContent: 'center' },
  avatarText: { color: '#1D4ED8', fontWeight: '700', fontSize: 18 },
  userName: { color: '#0B1F3A', fontSize: 18, fontWeight: '700' },
  userRole: { color: '#64748B', fontSize: 15 },
  menu: {
    position: 'absolute',
    right: 40,
    top: 78,
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#E1E8F2',
    padding: 6,
    minWidth: 170,
    shadowColor: '#0B1F3A',
    shadowOpacity: 0.12,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 8 },
  },
  menuItem: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12, paddingVertical: 10, borderRadius: 8 },
});
