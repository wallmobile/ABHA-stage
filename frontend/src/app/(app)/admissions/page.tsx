import { AdmissionsView } from '@/features/admissions/admissions-view';
import { requirePermission } from '@/lib/guard';

export default async function AdmissionsPage() {
  const me = await requirePermission('admission:read');
  return (
    <AdmissionsView
      facilities={me.facilities}
      canListFacilities={me.permissions.includes('facility:read')}
      meId={me.id}
      canManage={me.permissions.includes('admission:manage')}
      canWrite={me.permissions.includes('discharge:write')}
      canClinical={me.permissions.includes('clinical:read')}
    />
  );
}
