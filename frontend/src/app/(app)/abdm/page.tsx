import { AbdmStatusCard } from '@/features/abdm/abdm-status';
import { FacilityMapping, IntegrationLog } from '@/features/abha/facility-mapping';
import { PageHeader } from '@/components/ui/card';
import { NotAvailable } from '@/components/ui/states';
import { requirePermission } from '@/lib/guard';

export default async function AbdmPage() {
  const me = await requirePermission('abdm:status:read', 'tenant:read');
  return (
    <div>
      <PageHeader title="ABDM Integration" description="Ayushman Bharat Digital Mission integration status." />
      <AbdmStatusCard />
      {me.permissions.includes('abdm:facility:link') ? <FacilityMapping /> : null}
      {me.permissions.includes('abdm:facility:link') || me.permissions.includes('abdm:counter:manage') ? <IntegrationLog /> : null}
      <NotAvailable
        title="Health information consent and exchange monitoring (not part of Milestone 1)"
        needs={[
          'ABDM Milestones 2 and 3: care context linking, consent artefacts and health record exchange',
        ]}
      />
    </div>
  );
}
