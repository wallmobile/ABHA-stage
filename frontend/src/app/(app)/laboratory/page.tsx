import { LaboratoryView } from '@/features/operations/operations-views';
import { requirePermission } from '@/lib/guard';

export default async function LaboratoryPage() {
  const me = await requirePermission('lab:order:read');
  return (
    <LaboratoryView
      facilities={me.facilities}
      canListFacilities={me.permissions.includes('facility:read')}
      meId={me.id}
      canRecord={me.permissions.includes('lab:result:record')}
      canApprove={me.permissions.includes('lab:result:approve')}
    />
  );
}
