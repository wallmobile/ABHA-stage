import { ClinicalView } from '@/features/clinical/clinical-view';
import { requirePermission } from '@/lib/guard';

export default async function ClinicalPage() {
  const me = await requirePermission('clinical:read');
  return (
    <ClinicalView
      meId={me.id}
      canRecordHistory={me.permissions.includes('emr:history:record')}
      canAdmissions={me.permissions.includes('admission:read')}
    />
  );
}
