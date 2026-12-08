import { AppointmentsView } from '@/features/appointments/appointments-view';
import { requirePermission } from '@/lib/guard';

export default async function AppointmentsPage() {
  const me = await requirePermission('appointment:read');
  return (
    <AppointmentsView
      canManage={me.permissions.includes('appointment:manage')}
      facilities={me.facilities}
      canListFacilities={me.permissions.includes('facility:read')}
    />
  );
}
