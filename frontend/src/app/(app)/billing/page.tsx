import { BillingView } from '@/features/operations/operations-views';
import { requirePermission } from '@/lib/guard';

export default async function BillingPage() {
  const me = await requirePermission('invoice:manage', 'refund:approve');
  return <BillingView facilities={me.facilities} canListFacilities={me.permissions.includes('facility:read')} />;
}
