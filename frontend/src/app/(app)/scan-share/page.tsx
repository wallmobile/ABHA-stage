import { ScanShareView } from '@/features/abha/scan-share-view';
import { requirePermission } from '@/lib/guard';

export default async function ScanSharePage() {
  const me = await requirePermission('scanshare:manage', 'abdm:counter:manage');
  return (
    <ScanShareView
      canManageRequests={me.permissions.includes('scanshare:manage')}
      canManageCounters={me.permissions.includes('abdm:counter:manage')}
    />
  );
}
