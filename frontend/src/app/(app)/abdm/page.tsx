import { AbdmStatusCard } from '@/features/abdm/abdm-status';
import { CareContextSummary } from '@/features/abdm/care-contexts';
import { MonitoringDashboard } from '@/features/abdm/monitoring';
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
      <MonitoringDashboard isPlatform={!me.tenant} />
      {me.permissions.includes('abha:read') || me.permissions.includes('clinical:read') ? (
        <CareContextSummary facilities={me.facilities} canListFacilities={me.permissions.includes('facility:read')} />
      ) : null}
      {me.permissions.includes('abdm:facility:link') ? <FacilityMapping /> : null}
      {me.permissions.includes('abdm:facility:link') || me.permissions.includes('abdm:counter:manage') ? <IntegrationLog /> : null}
      <NotAvailable
        title="Consent and health record exchange"
        needs={[
          'ABDM Milestone 2 steps 10 and 11: discovery by the patient, consent artefacts and encrypted record transfer',
        ]}
      />
    </div>
  );
}
