import { AuditView } from '@/features/audit/audit-view';
import { requirePermission } from '@/lib/guard';

export default async function AuditLogsPage() {
  const me = await requirePermission('audit:read');
  return <AuditView isPlatform={me.tenant === null} />;
}
