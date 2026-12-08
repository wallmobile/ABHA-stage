import { ClinicalView } from '@/features/clinical/clinical-view';
import { requirePermission } from '@/lib/guard';

export default async function ClinicalPage() {
  await requirePermission('clinical:read');
  return <ClinicalView />;
}
