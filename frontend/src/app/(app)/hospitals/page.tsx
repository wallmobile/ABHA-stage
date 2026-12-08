import { HospitalsView } from '@/features/hospitals/hospitals-view';
import { requirePermission } from '@/lib/guard';

export default async function HospitalsPage() {
  const me = await requirePermission('tenant:read');
  return <HospitalsView canManage={me.permissions.includes('tenant:manage')} />;
}
