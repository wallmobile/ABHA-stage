import { AbdmStatusCard } from '@/features/abdm/abdm-status';
import { PageHeader } from '@/components/ui/card';
import { NotAvailable } from '@/components/ui/states';
import { requirePermission } from '@/lib/guard';

export default async function AbdmPage() {
  await requirePermission('abdm:status:read', 'tenant:read');
  return (
    <div>
      <PageHeader title="ABDM Integration" description="Ayushman Bharat Digital Mission integration status." />
      <AbdmStatusCard />
      <NotAvailable
        title="Event history, consent and health information exchange monitoring"
        needs={[
          'An ABDM adapter in the backend: mock first (clearly labelled), then sandbox using official credentials and specifications',
          'GET /api/v1/abdm/events plus persisted consent and health-information-exchange workflow records',
          'Retry actions for failed jobs, once a job runner exists',
          'ABDM client id and secret kept on the backend only; they are never exposed to the browser',
        ]}
      />
    </div>
  );
}
