import { ReportsView } from '@/features/reports/reports-view';
import { requirePermission } from '@/lib/guard';

export default async function ReportsPage() {
  await requirePermission('report:read', 'tenant:read');
  return <ReportsView />;
}
