import { PharmacyView } from '@/features/operations/operations-views';
import { requirePermission } from '@/lib/guard';

export default async function PharmacyPage() {
  const me = await requirePermission('prescription:read', 'inventory:manage');
  return (
    <PharmacyView
      facilities={me.facilities}
      canListFacilities={me.permissions.includes('facility:read')}
      canStock={me.permissions.includes('inventory:manage')}
    />
  );
}
