import { ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Empty, ErrorBanner, Loading } from '../../components/Screen';
import { colors, radius, spacing } from '../../theme/tokens';

export type Tone = 'success' | 'warning' | 'info' | 'danger' | 'neutral';

export interface Tile {
  label: string;
  value: string;
}

export interface ListRow {
  id: string;
  title: string;
  subtitle?: string;
  trailing?: string;
  badge?: { text: string; tone: Tone };
}

export interface DashboardModel {
  /** Hero card in the role's accent colour. */
  hero: { label: string; value: string };
  tiles: Tile[];
  listTitle: string;
  rows: ListRow[];
  emptyText: string;
}

interface Props {
  name: string;
  roleLabel: string;
  accent: string;
  model: DashboardModel | undefined;
  loading: boolean;
  error: boolean;
  onRetry: () => void;
  children?: ReactNode;
}

const TONES: Record<Tone, { bg: string; fg: string }> = {
  success: { bg: '#DCFCE7', fg: '#166534' },
  warning: { bg: '#FEF3C7', fg: '#92400E' },
  info: { bg: '#DBEAFE', fg: '#1E40AF' },
  danger: { bg: '#FEE2E2', fg: '#991B1B' },
  neutral: { bg: '#E5E7EB', fg: '#374151' },
};

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]!.toUpperCase())
    .join('');

export function DashboardLayout({ name, roleLabel, accent, model, loading, error, onRetry, children }: Props) {
  const today = new Date().toLocaleDateString('en-IN', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });

  return (
    <View style={styles.wrap}>
      <View style={styles.header}>
        <View style={{ flex: 1 }}>
          <Text accessibilityRole="header" style={styles.name}>
            {name}
          </Text>
          <Text style={styles.role}>{roleLabel}</Text>
        </View>
        <View style={[styles.avatar, { backgroundColor: accent }]}>
          <Text style={styles.avatarText}>{initials(name)}</Text>
        </View>
      </View>
      <Text style={styles.date}>{today}</Text>

      {error ? <ErrorBanner message="Could not load the dashboard." onRetry={onRetry} /> : null}
      {loading && !model ? <Loading label="Loading dashboard" /> : null}

      {model ? (
        <>
          <View style={[styles.hero, { backgroundColor: accent }]}>
            <Text style={styles.heroLabel}>{model.hero.label}</Text>
            <Text style={styles.heroValue}>{model.hero.value}</Text>
          </View>

          <View style={styles.tiles}>
            {model.tiles.map((t) => (
              <View key={t.label} style={styles.tile}>
                <Text style={styles.tileLabel}>{t.label}</Text>
                <Text style={styles.tileValue}>{t.value}</Text>
              </View>
            ))}
          </View>

          <Text style={styles.section}>{model.listTitle}</Text>
          <View style={styles.list}>
            {model.rows.length === 0 ? <Empty>{model.emptyText}</Empty> : null}
            {model.rows.map((r, i) => (
              <View key={r.id} style={[styles.row, i > 0 && styles.rowDivider]}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.rowTitle}>{r.title}</Text>
                  {r.subtitle ? <Text style={styles.rowSub}>{r.subtitle}</Text> : null}
                </View>
                {r.trailing ? <Text style={styles.rowTrailing}>{r.trailing}</Text> : null}
                {r.badge ? (
                  <View style={[styles.badge, { backgroundColor: TONES[r.badge.tone].bg }]}>
                    <Text style={[styles.badgeText, { color: TONES[r.badge.tone].fg }]}>{r.badge.text}</Text>
                  </View>
                ) : null}
              </View>
            ))}
          </View>
        </>
      ) : null}
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: spacing.md },
  header: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  name: { fontSize: 20, fontWeight: '700', color: colors.text },
  role: { fontSize: 13, color: colors.textMuted },
  avatar: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  avatarText: { color: '#FFFFFF', fontWeight: '700' },
  date: { fontSize: 13, color: colors.textMuted },
  hero: { borderRadius: 20, padding: spacing.lg, gap: spacing.xs },
  heroLabel: { color: '#FFFFFF', fontSize: 14, fontWeight: '600' },
  heroValue: { color: '#FFFFFF', fontSize: 40, fontWeight: '800' },
  tiles: { flexDirection: 'row', gap: spacing.sm },
  tile: {
    flex: 1,
    backgroundColor: colors.surface,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.md,
    gap: spacing.xs,
  },
  tileLabel: { fontSize: 12, color: colors.textMuted },
  tileValue: { fontSize: 22, fontWeight: '700', color: colors.text },
  section: { fontSize: 16, fontWeight: '700', color: colors.text, marginTop: spacing.sm },
  list: {
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: spacing.md,
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingVertical: spacing.md },
  rowDivider: { borderTopWidth: 1, borderTopColor: colors.border },
  rowTitle: { fontSize: 15, fontWeight: '600', color: colors.text },
  rowSub: { fontSize: 12, color: colors.textMuted },
  rowTrailing: { fontSize: 13, color: colors.textMuted },
  badge: { borderRadius: 999, paddingHorizontal: spacing.sm, paddingVertical: 4 },
  badgeText: { fontSize: 12, fontWeight: '600' },
});
