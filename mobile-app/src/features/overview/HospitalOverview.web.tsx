import { useQuery } from '@tanstack/react-query';
import { Building2, CalendarDays, ChevronRight, ClipboardList, Clock, LogOut, UserRound, Users, UsersRound, Zap, type LucideIcon } from 'lucide-react';
import { useRouter } from 'expo-router';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { apiFetch } from '../../api/client';
import { openAdmin } from '../../components/web/WebShell.web';
import { useAuth } from '../auth/AuthContext';
import { activityDetail, activityTitle, timeAgo } from './activity';

interface Summary {
  totals: { patients: number; appointments: number; users: number; facilities: number; activeFacilities: number };
  recentActivity: { id: string; action: string; resourceType: string; actor: string | null; createdAt: string }[];
}

const nf = new Intl.NumberFormat('en-IN');

const RESOURCE_ICON: Record<string, LucideIcon> = {
  Appointment: CalendarDays,
  Patient: UserRound,
  User: Users,
  Facility: Building2,
};

function Chevron() {
  return (
    <View style={styles.chev}>
      <ChevronRight size={20} color="#2563EB" aria-hidden />
    </View>
  );
}

function Kpi({ label, value, icon: Icon, bg, fg, onPress }: { label: string; value: string; icon: LucideIcon; bg: string; fg: string; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="link" accessibilityLabel={`${label}: ${value}`} onPress={onPress} style={styles.kpi}>
      <View style={[styles.kpiIcon, { backgroundColor: bg }]}>
        <Icon size={34} color={fg} strokeWidth={1.8} aria-hidden />
      </View>
      <View style={{ flex: 1 }}>
        <Text style={styles.kpiLabel}>{label}</Text>
        <View style={styles.kpiBottom}>
          <Text style={styles.kpiValue}>{value}</Text>
          <Chevron />
        </View>
      </View>
    </Pressable>
  );
}

function QuickAction({
  title, text, icon: Icon, bg, fg, onPress,
}: { title: string; text: string; icon: LucideIcon; bg: string; fg: string; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={styles.action}>
      <View style={[styles.actionIcon, { backgroundColor: bg }]}>
        <Icon size={32} color={fg} strokeWidth={1.8} aria-hidden />
      </View>
      <View style={{ flex: 1 }}>
        <Text style={styles.actionTitle}>{title}</Text>
        <Text style={styles.actionText}>{text}</Text>
      </View>
      <Chevron />
    </Pressable>
  );
}

export function HospitalOverview() {
  const { me, can, facility, signOut } = useAuth();
  const router = useRouter();
  const q = useQuery({
    queryKey: ['overview-summary'],
    refetchInterval: 60_000,
    queryFn: ({ signal }) => apiFetch<Summary>('/api/v1/dashboard/summary?days=30', { signal }),
  });
  const s = q.data;
  const today = new Date().toLocaleDateString('en-GB', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' }).replace(',', ',');
  const where = me?.tenant?.name ?? 'Platform';

  return (
    <ScrollView contentContainerStyle={styles.page}>
      <View style={styles.titleRow}>
        <View style={{ flex: 1 }}>
          <Text accessibilityRole="header" style={styles.title}>
            Hospital Overview
          </Text>
          <Text style={styles.subtitle}>Welcome back, {me?.fullName}! Here&apos;s what&apos;s happening today.</Text>
        </View>
        <View style={styles.datePill}>
          <CalendarDays size={22} color="#2563EB" aria-hidden />
          <Text style={styles.dateText}>{today}</Text>
        </View>
      </View>

      {q.isError ? (
        <View accessibilityRole="alert" style={styles.card}>
          <Text style={{ color: '#CF222E', fontSize: 16 }}>Could not load the overview.</Text>
          <Pressable onPress={() => void q.refetch()}>
            <Text style={{ color: '#2563EB', fontWeight: '600', marginTop: 8 }}>Try again</Text>
          </Pressable>
        </View>
      ) : null}

      <View style={styles.kpiRow}>
        <Kpi label="Total Patients" value={s ? nf.format(s.totals.patients) : '–'} icon={Users} bg="#E3EDFC" fg="#2563EB" onPress={() => router.push('/patients' as never)} />
        <Kpi label="Appointments" value={s ? nf.format(s.totals.appointments) : '–'} icon={CalendarDays} bg="#DDF5EE" fg="#0D9488" onPress={() => router.push('/appointments' as never)} />
        <Kpi label="Staff" value={s ? nf.format(s.totals.users) : '–'} icon={UsersRound} bg="#ECE8FB" fg="#6D4CD4" onPress={() => openAdmin('/users')} />
        <Kpi label="Facilities" value={s ? nf.format(s.totals.activeFacilities) : '–'} icon={Building2} bg="#FDEBE1" fg="#EA580C" onPress={() => openAdmin('/facilities')} />
      </View>

      <View style={styles.card}>
        <View style={styles.cardHead}>
          <Clock size={26} color="#0B1F3A" aria-hidden />
          <Text style={styles.cardTitle}>Recent Activity</Text>
          <View style={{ flex: 1 }} />
          {can('audit:read') ? (
            <Pressable accessibilityRole="link" onPress={() => openAdmin('/audit-logs')}>
              <Text style={styles.link}>View all</Text>
            </Pressable>
          ) : null}
        </View>
        <View style={styles.table}>
          <View style={[styles.tr, styles.thead]}>
            {['Activity', 'Details', 'By', 'Location', 'Time'].map((h, i) => (
              <Text key={h} style={[styles.th, COLS[i]]}>
                {h}
              </Text>
            ))}
          </View>
          {!s ? (
            <ActivityIndicator accessibilityLabel="Loading activity" style={{ margin: 28 }} />
          ) : s.recentActivity.length === 0 ? (
            <Text style={styles.empty}>No recent activity.</Text>
          ) : (
            s.recentActivity.slice(0, 5).map((a, idx) => (
              <View key={a.id} style={[styles.tr, idx > 0 && styles.rowBorder]}>
                <View style={[COLS[0], styles.activityCell]}>
                  <View style={styles.rowIcon}>
                    {(() => {
                      const Icon = RESOURCE_ICON[a.resourceType] ?? ClipboardList;
                      return <Icon size={22} color="#2563EB" aria-hidden />;
                    })()}
                  </View>
                  <Text style={styles.cellBold}>{activityTitle(a.action)}</Text>
                </View>
                <Text style={[styles.cell, COLS[1]]}>{activityDetail(a.action, a.resourceType)}</Text>
                <Text style={[styles.cell, COLS[2]]}>{a.actor ?? 'System'}</Text>
                <View style={COLS[3]}>
                  <Text style={styles.cell}>{where}</Text>
                  {facility ? <Text style={styles.cellMuted}>{facility.name}</Text> : null}
                </View>
                <Text style={[styles.cell, COLS[4]]}>{timeAgo(a.createdAt)}</Text>
              </View>
            ))
          )}
        </View>
      </View>

      <View style={styles.card}>
        <View style={styles.cardHead}>
          <Zap size={26} color="#4F46E5" aria-hidden />
          <Text style={styles.cardTitle}>Quick Actions</Text>
        </View>
        <View style={styles.actionRow}>
          {can('patient:read') ? (
            <QuickAction title="Patients" text="View and manage patient records" icon={Users} bg="#E3EDFC" fg="#2563EB" onPress={() => router.push('/patients' as never)} />
          ) : null}
          {can('appointment:read') && facility ? (
            <QuickAction title="Today's appointments" text="View today's scheduled appointments" icon={CalendarDays} bg="#DDF5EE" fg="#0D9488" onPress={() => router.push('/appointments' as never)} />
          ) : null}
          {can('appointment:read') && facility ? (
            <QuickAction title="OPD queue" text="Manage OPD queue and tokens" icon={UserRound} bg="#ECE8FB" fg="#6D4CD4" onPress={() => router.push('/queue' as never)} />
          ) : null}
        </View>
      </View>

      <Pressable accessibilityRole="button" onPress={() => void signOut()} style={styles.signOut}>
        <LogOut size={22} color="#2563EB" aria-hidden />
        <Text style={styles.signOutText}>Sign out</Text>
      </Pressable>
    </ScrollView>
  );
}

const COLS = [{ flex: 1.5 }, { flex: 1.3 }, { flex: 1.3 }, { flex: 1.6 }, { flex: 0.9 }];

const styles = StyleSheet.create({
  page: { padding: 40, gap: 26, maxWidth: 1500, width: '100%', alignSelf: 'center' },
  titleRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 20 },
  title: { fontSize: 42, fontWeight: '800', color: '#0B1F3A' },
  subtitle: { fontSize: 19, color: '#475569', marginTop: 6 },
  datePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 22,
    height: 58,
    backgroundColor: '#E6EEFB',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#D5E2F7',
  },
  dateText: { color: '#1D4ED8', fontSize: 17, fontWeight: '600' },
  kpiRow: { flexDirection: 'row', gap: 24, flexWrap: 'wrap' },
  kpi: {
    flexGrow: 1,
    flexBasis: 240,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 20,
    padding: 22,
    backgroundColor: '#FFFFFF',
    borderRadius: 18,
    borderWidth: 1,
    borderColor: '#E4EAF4',
    shadowColor: '#0B1F3A',
    shadowOpacity: 0.05,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
  },
  kpiIcon: { width: 76, height: 76, borderRadius: 38, alignItems: 'center', justifyContent: 'center' },
  kpiLabel: { fontSize: 18, color: '#475569' },
  kpiBottom: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  kpiValue: { fontSize: 46, fontWeight: '800', color: '#0B1F3A' },
  chev: { width: 40, height: 40, borderRadius: 20, backgroundColor: '#E6EEFB', alignItems: 'center', justifyContent: 'center' },
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 18,
    borderWidth: 1,
    borderColor: '#E4EAF4',
    padding: 24,
    gap: 18,
  },
  cardHead: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  cardTitle: { fontSize: 24, fontWeight: '700', color: '#0B1F3A' },
  link: { color: '#2563EB', fontSize: 17, fontWeight: '600' },
  table: { borderWidth: 1, borderColor: '#E9EEF6', borderRadius: 14, overflow: 'hidden' },
  tr: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 22, paddingVertical: 16, gap: 12 },
  thead: { backgroundColor: '#F3F6FB' },
  th: { fontSize: 15, color: '#475569' },
  rowBorder: { borderTopWidth: 1, borderTopColor: '#EEF2F8' },
  activityCell: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  rowIcon: { width: 48, height: 48, borderRadius: 12, backgroundColor: '#E6EEFB', alignItems: 'center', justifyContent: 'center' },
  cell: { fontSize: 16, color: '#1F2937' },
  cellBold: { fontSize: 17, fontWeight: '700', color: '#0B1F3A', flexShrink: 1 },
  cellMuted: { fontSize: 14, color: '#64748B' },
  empty: { padding: 28, textAlign: 'center', color: '#64748B', fontSize: 16 },
  actionRow: { flexDirection: 'row', gap: 20, flexWrap: 'wrap' },
  action: {
    flexGrow: 1,
    flexBasis: 300,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    padding: 16,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: '#E4EAF4',
    backgroundColor: '#FFFFFF',
  },
  actionIcon: { width: 66, height: 66, borderRadius: 33, alignItems: 'center', justifyContent: 'center' },
  actionTitle: { fontSize: 21, fontWeight: '700', color: '#0B1F3A' },
  actionText: { fontSize: 14, color: '#64748B', marginTop: 4 },
  signOut: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
    height: 60,
    borderRadius: 14,
    borderWidth: 2,
    borderColor: '#2563EB',
    backgroundColor: '#FFFFFF',
  },
  signOutText: { color: '#1D4ED8', fontSize: 18, fontWeight: '600' },
});
