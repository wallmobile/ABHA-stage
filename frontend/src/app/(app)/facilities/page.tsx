import { FacilitiesView } from '@/features/facilities/facilities-view';
import { requirePermission } from '@/lib/guard';

export default async function FacilitiesPage() {
  const me = await requirePermission('facility:read');
  return <FacilitiesView isPlatform={me.tenant === null} canManage={me.permissions.includes('facility:manage')} />;
}
