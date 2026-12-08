import { redirect } from 'next/navigation';
import type { ReactNode } from 'react';
import { AppShell } from '@/components/layout/app-shell';
import { Providers } from '@/components/providers';
import { getMe } from '@/lib/api';
import { forwardedForCurrentRequest } from '@/lib/forwarded';
import { API_URL, clearSession, getAccessToken } from '@/lib/session';

async function logout() {
  'use server';
  const token = await getAccessToken();
  if (token) {
    await fetch(`${API_URL}/api/v1/auth/logout`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, ...(await forwardedForCurrentRequest()) } }).catch(() => undefined);
  }
  await clearSession();
  redirect('/login');
}

export default async function AppLayout({ children }: { children: ReactNode }) {
  const me = await getMe();
  return (
    <Providers>
      <AppShell
        logoutAction={logout}
        user={{
          fullName: me.fullName,
          email: me.email,
          roles: me.roles,
          permissions: me.permissions,
          tenantName: me.tenant?.name ?? null,
        }}
      >
        {children}
      </AppShell>
    </Providers>
  );
}
