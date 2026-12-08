import { DashboardView } from '@/features/dashboard/dashboard-view';
import { getMe } from '@/lib/api';

export default async function DashboardPage() {
  const me = await getMe();
  const canSummary = me.permissions.includes('tenant:read') || me.permissions.includes('report:read');
  if (!canSummary) {
    return (
      <div className="rounded-xl border border-line bg-surface p-8">
        <h1 className="text-xl font-semibold">Welcome back, {me.fullName}</h1>
        <p className="mt-2 text-sm text-muted">
          Your role does not include the network dashboard. Use the menu to open the modules you have access to.
        </p>
      </div>
    );
  }
  return <DashboardView userName={me.fullName} />;
}
