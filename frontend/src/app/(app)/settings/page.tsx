import { Card, CardHeader, PageHeader } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { getMe } from '@/lib/api';
import { ROLE_LABELS } from '@/lib/format';

export default async function SettingsPage() {
  const me = await getMe();
  return (
    <div>
      <PageHeader title="Settings" description="Your profile and access." />
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader title="Profile" />
          <dl className="grid grid-cols-3 gap-y-3 p-5 text-sm">
            <dt className="text-muted">Name</dt>
            <dd className="col-span-2 font-medium">{me.fullName}</dd>
            <dt className="text-muted">Email</dt>
            <dd className="col-span-2">{me.email}</dd>
            <dt className="text-muted">Hospital</dt>
            <dd className="col-span-2">{me.tenant ? `${me.tenant.name} (${me.tenant.code})` : 'Platform-level account'}</dd>
            <dt className="text-muted">Roles</dt>
            <dd className="col-span-2 flex flex-wrap gap-1">
              {me.roles.map((r) => (
                <Badge key={r} tone="info">
                  {ROLE_LABELS[r] ?? r}
                </Badge>
              ))}
            </dd>
          </dl>
        </Card>
        <Card>
          <CardHeader title="Facilities" />
          <ul className="divide-y divide-line p-2">
            {me.facilities.length === 0 ? <li className="p-3 text-sm text-muted">No facility assignments.</li> : null}
            {me.facilities.map((f) => (
              <li key={f.id} className="flex items-center justify-between px-3 py-2.5 text-sm">
                <span>{f.name}</span>
                <code className="text-xs text-muted">{f.code}</code>
              </li>
            ))}
          </ul>
        </Card>
        <Card className="lg:col-span-2">
          <CardHeader title="Security" />
          <p className="p-5 text-sm text-muted">
            Sessions are held in secure, HttpOnly cookies and renew automatically. Use <strong>Sign out</strong> in the top bar to
            end this session; password changes and notification preferences need backend endpoints that are not available yet.
          </p>
        </Card>
      </div>
    </div>
  );
}
