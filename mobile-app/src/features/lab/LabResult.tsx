import { Text, View } from 'react-native';
import { Muted } from '../../components/Screen';
import { colors, spacing } from '../../theme/tokens';

export type DiagnosticCategory = 'LABORATORY' | 'IMAGING' | 'OTHER';
export const CATEGORY_OPTIONS: { value: DiagnosticCategory; label: string }[] = [
  { value: 'LABORATORY', label: 'Laboratory' },
  { value: 'IMAGING', label: 'Imaging' },
];

export interface ResultComponent { id: string; name: string; value: string; unit: string | null; referenceRange: string | null; flag: string | null }
export interface LabResultData {
  value: string; unit: string | null; referenceRange?: string | null; flag: string | null; conclusion?: string | null;
  enteredById?: string; components?: ResultComponent[];
}

const flagColor = (f: string | null) => (f === 'CRITICAL' ? colors.danger : f === 'HIGH' || f === 'LOW' ? colors.warning : colors.text);

/** Parameters, report text and attached-file count of one result. Files open only on the web portal. */
export function LabResultView({ r, files = 0 }: { r: LabResultData; files?: number }) {
  const parts = r.components ?? [];
  return (
    <View style={{ gap: spacing.xs }}>
      {parts.length ? (
        parts.map((c) => (
          <Text key={c.id} style={{ color: flagColor(c.flag) }}>
            {c.name}: {c.value} {c.unit ?? ''}
            {c.referenceRange ? ` (ref ${c.referenceRange})` : ''}
            {c.flag && c.flag !== 'NORMAL' ? ` · ${c.flag}` : ''}
          </Text>
        ))
      ) : !r.conclusion || r.value !== r.conclusion ? (
        <Text style={{ color: flagColor(r.flag) }}>
          Result: {r.value} {r.unit ?? ''}
          {r.flag && r.flag !== 'NORMAL' ? ` (${r.flag})` : ''}
        </Text>
      ) : null}
      {r.conclusion ? <Text style={{ color: colors.text }}>Report: {r.conclusion}</Text> : null}
      {files ? <Muted>{files} report file{files > 1 ? 's' : ''} attached · open on the web portal</Muted> : null}
    </View>
  );
}
