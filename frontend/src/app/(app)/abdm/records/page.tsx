import { HiuDesk } from '@/features/abdm/hiu';
import { PageHeader } from '@/components/ui/card';
import { requirePermission } from '@/lib/guard';

export default async function RecordsFromOthersPage() {
  const me = await requirePermission('abdm:hiu:read', 'abdm:hiu:request');
  return (
    <div>
      <PageHeader
        title="Records from other providers"
        description="Ask a patient, through their consent manager, for records another hospital holds. Records arrive only if the patient agrees."
      />
      <HiuDesk facilities={me.facilities} canRequest={me.permissions.includes('abdm:hiu:request')} canListFacilities={me.permissions.includes('facility:read')} />
    </div>
  );
}
