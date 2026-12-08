import { PatientsView } from '@/features/patients/patients-view';
import { requirePermission } from '@/lib/guard';

export default async function PatientsPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const me = await requirePermission('patient:read');
  const { q } = await searchParams;
  return (
    <PatientsView
      canRegister={me.permissions.includes('patient:register')}
      initialQuery={q ?? ''}
      canReadAbha={me.permissions.includes('abha:read')}
      canManageAbha={me.permissions.includes('abha:manage')}
    />
  );
}
