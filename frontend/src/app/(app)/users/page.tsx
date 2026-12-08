import { UsersView } from '@/features/users/users-view';
import { requirePermission } from '@/lib/guard';

export default async function UsersPage() {
  const me = await requirePermission('user:read');
  return <UsersView isPlatform={me.tenant === null} canManage={me.permissions.includes('user:manage')} />;
}
