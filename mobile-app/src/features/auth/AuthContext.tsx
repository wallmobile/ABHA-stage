import { useQueryClient } from '@tanstack/react-query';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ApiError, apiFetch, setSessionExpiredHandler } from '../../api/client';
import { clearTokens, loadTokens, saveTokens } from '../../api/session';
import type { LoginForm } from './schema';

export interface Me {
  id: string;
  email: string;
  fullName: string;
  roles: string[];
  permissions: string[];
  tenant: { id: string; name: string; code: string } | null;
  facilities: { id: string; name: string; code: string; timezone: string }[];
}

type Status = 'loading' | 'signedOut' | 'signedIn';

interface AuthValue {
  status: Status;
  me: Me | null;
  /** Set when the previous session ended unexpectedly, so the login screen can explain why. */
  sessionExpired: boolean;
  signIn: (form: LoginForm) => Promise<void>;
  signOut: () => Promise<void>;
  /** The facility the user is currently working in (first assigned by default). */
  facility: Me['facilities'][number] | null;
  setFacilityId: (id: string) => void;
  can: (permission: string) => boolean;
}

const AuthContext = createContext<AuthValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status>('loading');
  const [me, setMe] = useState<Me | null>(null);
  const [sessionExpired, setSessionExpired] = useState(false);
  const [facilityId, setFacilityId] = useState<string | null>(null);
  const queryClient = useQueryClient();

  // Patient data fetched by the last user must not survive into the next session on a shared device.
  // Runs after the signed-in screens have unmounted, so nothing refetches what is being thrown away.
  useEffect(() => {
    if (status !== 'signedOut') return;
    void queryClient.cancelQueries();
    queryClient.clear();
  }, [status, queryClient]);

  useEffect(() => {
    setSessionExpiredHandler(() => {
      setMe(null);
      setSessionExpired(true);
      setStatus('signedOut');
    });
    return () => setSessionExpiredHandler(undefined);
  }, []);

  // Restore a previous session; the server remains the authority on whether it is still valid.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const tokens = await loadTokens();
      if (!tokens) return !cancelled && setStatus('signedOut');
      try {
        const profile = await apiFetch<Me>('/api/v1/auth/me');
        if (!cancelled) {
          setMe(profile);
          setStatus('signedIn');
        }
      } catch (e) {
        // Network trouble must not destroy a possibly valid session; only auth failures do.
        if (e instanceof ApiError && e.status === 401) await clearTokens();
        if (!cancelled) setStatus('signedOut');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const signIn = useCallback(async (form: LoginForm) => {
    const tenantCode = form.tenantCode?.trim() || undefined;
    // Belt and braces: nothing cached may carry over to whoever signs in next.
    queryClient.clear();
    const tokens = await apiFetch<{ accessToken: string; refreshToken: string }>('/api/v1/auth/login', {
      method: 'POST',
      auth: false,
      body: { email: form.email, password: form.password, tenantCode, deviceInfo: 'mobile-app' },
    });
    await saveTokens(tokens);
    const profile = await apiFetch<Me>('/api/v1/auth/me');
    setSessionExpired(false);
    setMe(profile);
    setStatus('signedIn');
  }, [queryClient]);

  const signOut = useCallback(async () => {
    try {
      await apiFetch('/api/v1/auth/logout', { method: 'POST' });
    } catch {
      // Local sign-out proceeds even if the server can't be reached; the refresh token expires server-side.
    }
    await clearTokens();
    setMe(null);
    setFacilityId(null);
    setStatus('signedOut');
  }, []);

  const facility = me?.facilities.find((f) => f.id === facilityId) ?? me?.facilities[0] ?? null;

  const value = useMemo<AuthValue>(
    () => ({ status, me, sessionExpired, signIn, signOut, facility, setFacilityId, can: (p) => !!me?.permissions.includes(p) }),
    [status, me, sessionExpired, signIn, signOut, facility],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
