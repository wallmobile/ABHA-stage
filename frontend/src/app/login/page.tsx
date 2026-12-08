import { Activity, ShieldCheck } from 'lucide-react';
import { redirect } from 'next/navigation';
import { Input } from '@/components/ui/form';
import { forwardedForCurrentRequest } from '@/lib/forwarded';
import { API_URL, setSession, type TokenPair } from '@/lib/session';

async function login(formData: FormData) {
  'use server';
  const tenantCode = String(formData.get('tenantCode') ?? '').trim();
  const res = await fetch(`${API_URL}/api/v1/auth/login`, {
    method: 'POST',
    // Per-user login rate limit and audit IP, instead of this server's address for everyone.
    headers: { 'Content-Type': 'application/json', ...(await forwardedForCurrentRequest()) },
    body: JSON.stringify({
      email: String(formData.get('email') ?? ''),
      password: String(formData.get('password') ?? ''),
      tenantCode: tenantCode || undefined,
      deviceInfo: 'admin-web',
    }),
    cache: 'no-store',
  });
  if (res.status === 429) redirect('/login?error=rate');
  if (!res.ok) redirect('/login?error=invalid');
  await setSession((await res.json()) as TokenPair);
  redirect('/dashboard');
}

const MESSAGES: Record<string, string> = {
  invalid: 'Sign in failed. Check your hospital code, email and password.',
  rate: 'Too many attempts. Please wait a minute and try again.',
  expired: 'Your session has ended. Please sign in again.',
  unavailable: 'The server could not be reached. Please try again in a minute.',
};

const BRAND = process.env.NEXT_PUBLIC_BRAND_NAME ?? 'MediCare+';

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams;
  return (
    <main className="grid min-h-screen lg:grid-cols-2">
      <section className="hidden flex-col justify-between bg-navy p-10 text-white lg:flex">
        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary">
            <Activity className="h-5 w-5" aria-hidden />
          </span>
          <span className="text-lg font-bold">{BRAND}</span>
        </div>
        <div>
          <h2 className="max-w-md text-3xl font-semibold leading-tight">One place to run every hospital on your network.</h2>
          <p className="mt-4 max-w-md text-slate-300">
            Hospitals, facilities, staff, patients, appointments, laboratory, pharmacy and billing, with role-based access and
            a full audit trail.
          </p>
        </div>
        <p className="flex items-center gap-2 text-sm text-slate-400">
          <ShieldCheck className="h-4 w-4" aria-hidden /> Sessions are protected with secure, HttpOnly cookies.
        </p>
      </section>

      <section className="flex items-center justify-center p-6">
        <div className="w-full max-w-sm">
          <h1 className="text-2xl font-semibold">Sign in</h1>
          <p className="mt-1 text-sm text-muted">Administration portal</p>
          <form action={login} className="mt-6 space-y-4">
            <div className="space-y-1">
              <label htmlFor="tenantCode" className="block text-xs font-medium text-muted">
                Hospital code <span className="font-normal">(leave blank for platform admins)</span>
              </label>
              <Input id="tenantCode" name="tenantCode" autoComplete="organization" autoCapitalize="none" />
            </div>
            <div className="space-y-1">
              <label htmlFor="email" className="block text-xs font-medium text-muted">
                Email
              </label>
              <Input id="email" name="email" type="email" required autoComplete="username" />
            </div>
            <div className="space-y-1">
              <label htmlFor="password" className="block text-xs font-medium text-muted">
                Password
              </label>
              <Input id="password" name="password" type="password" required autoComplete="current-password" />
            </div>
            {error && MESSAGES[error] ? (
              <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-red-800">
                {MESSAGES[error]}
              </p>
            ) : null}
            <button
              type="submit"
              className="h-11 w-full rounded-lg bg-primary text-sm font-semibold text-white hover:bg-primary-dark"
            >
              Sign in
            </button>
          </form>
        </div>
      </section>
    </main>
  );
}
