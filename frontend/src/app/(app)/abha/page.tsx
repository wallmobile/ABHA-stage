import { AbhaDesk } from '@/features/abha/abha-desk';
import { requirePermission } from '@/lib/guard';

export default async function AbhaPage({ searchParams }: { searchParams: Promise<{ patientId?: string }> }) {
  const me = await requirePermission('abha:manage');
  const { patientId } = await searchParams;
  return (
    <AbhaDesk
      facilities={me.facilities}
      workerName={me.fullName}
      presetPatientId={patientId && /^[0-9a-f-]{36}$/i.test(patientId) ? patientId : undefined}
      canRegister={me.permissions.includes('patient:register')}
    />
  );
}
