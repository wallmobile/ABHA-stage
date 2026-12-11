import { useRouter } from 'expo-router';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Button } from '../components/Button';
import { Card, Heading, Muted, Screen } from '../components/Screen';
import { useAuth } from '../features/auth/AuthContext';
import { useWideWeb } from '../components/web/useWideWeb';
import { dashboardRoleFor, RoleDashboard } from '../features/dashboard/RoleDashboard';
import { HospitalOverview } from '../features/overview/HospitalOverview';
import { colors, radius, spacing } from '../theme/tokens';

const ROLE_LABELS: Record<string, string> = {
  SUPER_ADMIN: 'Super Admin',
  HOSPITAL_ADMIN: 'Hospital Admin',
  DOCTOR: 'Doctor',
  RECEPTIONIST: 'Receptionist',
  NURSE: 'Nurse',
  LAB_STAFF: 'Laboratory Staff',
  PHARMACIST: 'Pharmacist',
  BILLING_STAFF: 'Billing Staff',
};

export default function Home() {
  const { me, can, facility, setFacilityId, signOut } = useAuth();
  const router = useRouter();
  const hasFacility = !!facility;
  const hasAnyScreen =
    can('patient:read') || (hasFacility && (can('appointment:read') || can('lab:order:read') || can('prescription:read') || can('invoice:manage') || can('abha:manage')));

  const dashRole = dashboardRoleFor(me?.roles);
  const wide = useWideWeb();
  if (wide && me?.roles.includes('HOSPITAL_ADMIN')) return <HospitalOverview />;

  const actions = [
    can('patient:read') && { href: '/patients', label: 'Patients', glyph: '👥', tint: '#DBEAFE' },
    can('appointment:read') && hasFacility && { href: '/appointments', label: "Today's appointments", glyph: '📅', tint: '#EDE9FE' },
    can('appointment:read') && hasFacility && { href: '/queue', label: 'OPD queue', glyph: '🩺', tint: '#CCFBF1' },
    can('lab:order:read') && can('lab:result:record') && hasFacility && { href: '/lab', label: 'Laboratory', glyph: '🧪', tint: '#FFEDD5' },
    can('prescription:read') && hasFacility && { href: '/pharmacy', label: 'Pharmacy', glyph: '💊', tint: '#F3E8FF' },
    can('abha:manage') && hasFacility && { href: '/abha/create', label: 'Create ABHA', glyph: '🪪', tint: '#DCFCE7' },
    can('invoice:manage') && hasFacility && { href: '/billing', label: 'Billing', glyph: '🧾', tint: '#FCE7F3' },
  ].filter(Boolean) as { href: string; label: string; glyph: string; tint: string }[];

  return (
    <Screen>
      {dashRole ? (
        <>
          <RoleDashboard role={dashRole} />
          <Muted>{me?.tenant ? me.tenant.name : 'Platform'}</Muted>
        </>
      ) : (
        <>
          <Heading>{me?.fullName}</Heading>
          <Muted>
            {me?.roles.map((r) => ROLE_LABELS[r] ?? r).join(', ')}
            {me?.tenant ? ` · ${me.tenant.name}` : ' · Platform'}
          </Muted>
        </>
      )}

      {me && me.facilities.length > 1 ? (
        <Card>
          <Muted>Working at</Muted>
          <View style={{ gap: spacing.sm }}>
            {me.facilities.map((f) => (
              <Pressable
                key={f.id}
                accessibilityRole="radio"
                accessibilityState={{ selected: f.id === facility?.id }}
                onPress={() => setFacilityId(f.id)}
                style={{
                  padding: spacing.md,
                  borderRadius: radius.md,
                  borderWidth: 1,
                  borderColor: f.id === facility?.id ? colors.primary : colors.border,
                }}
              >
                <Text style={{ color: colors.text }}>{f.name}</Text>
              </Pressable>
            ))}
          </View>
        </Card>
      ) : facility ? (
        <Muted>{facility.name}</Muted>
      ) : null}

      {!hasFacility && me?.tenant ? (
        <Muted>You are not assigned to a facility yet. Ask your hospital administrator.</Muted>
      ) : null}

      {hasAnyScreen ? (
        <>
          <Text accessibilityRole="header" style={styles.section}>
            Quick actions
          </Text>
          <View style={styles.grid}>
            {actions.map((a) => (
              <Pressable
                key={a.href}
                accessibilityRole="button"
                accessibilityLabel={a.label}
                onPress={() => router.push(a.href as never)}
                style={styles.action}
              >
                <View style={[styles.glyph, { backgroundColor: a.tint }]}>
                  <Text style={styles.glyphText}>{a.glyph}</Text>
                </View>
                <Text style={styles.actionLabel}>{a.label}</Text>
              </Pressable>
            ))}
          </View>
        </>
      ) : (
        <Muted>Your role has no screens in this release yet.</Muted>
      )}

      <Button label="Sign out" variant="secondary" onPress={() => void signOut()} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  section: { fontSize: 16, fontWeight: '700', color: colors.text, marginTop: spacing.sm },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  action: {
    flexBasis: '47%',
    flexGrow: 1,
    backgroundColor: colors.surface,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.md,
    gap: spacing.sm,
    minHeight: 96,
  },
  glyph: { width: 44, height: 44, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  glyphText: { fontSize: 22 },
  actionLabel: { fontSize: 14, fontWeight: '600', color: colors.text },
});
