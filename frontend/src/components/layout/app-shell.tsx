'use client';

import { Bell, ChevronDown, ChevronLeft, ChevronRight, LogOut, Menu, Search, X } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { BRAND, visibleNav } from './nav';

export interface ShellUser {
  fullName: string;
  email: string;
  roles: string[];
  permissions: string[];
  tenantName: string | null;
}

const COLLAPSE_KEY = 'hms.sidebar.collapsed';

const initials = (name: string) =>
  name.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]!.toUpperCase()).join('');

const ROLE_TITLES: Record<string, string> = {
  SUPER_ADMIN: 'Platform Administrator',
  HOSPITAL_ADMIN: 'Hospital Administrator',
  DOCTOR: 'Doctor',
  RECEPTIONIST: 'Receptionist',
  NURSE: 'Nurse',
  LAB_STAFF: 'Laboratory Staff',
  PHARMACIST: 'Pharmacist',
  BILLING_STAFF: 'Billing Staff',
};

function Logo() {
  return (
    <Link href="/dashboard" className="flex items-center gap-2.5" aria-label={`${BRAND.name} home`}>
      <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary text-white shadow-sm">
        <BRAND.icon className="h-5 w-5" aria-hidden />
      </span>
      <span className="leading-tight">
        <span className="block text-[17px] font-extrabold tracking-tight text-navy">{BRAND.name}</span>
        <span className="block text-[11px] text-muted">{BRAND.tagline}</span>
      </span>
    </Link>
  );
}

export function AppShell({
  user,
  logoutAction,
  children,
}: {
  user: ShellUser;
  logoutAction: () => Promise<void>;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const [collapsed, setCollapsed] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const [menu, setMenu] = useState(false);

  useEffect(() => {
    try {
      setCollapsed(localStorage.getItem(COLLAPSE_KEY) === '1');
    } catch {
      /* storage unavailable: default expanded */
    }
  }, []);
  useEffect(() => setDrawer(false), [pathname]);

  const toggle = () =>
    setCollapsed((c) => {
      try {
        localStorage.setItem(COLLAPSE_KEY, c ? '0' : '1');
      } catch {
        /* ignore */
      }
      return !c;
    });

  const isPlatform = user.tenantName === null;
  const items = visibleNav(user.permissions, isPlatform);
  const title = ROLE_TITLES[user.roles[0] ?? ''] ?? user.roles[0] ?? '';

  const sidebar = (compact: boolean) => (
    <nav aria-label="Main" className="flex h-full flex-col rounded-2xl bg-navy text-slate-200 shadow-xl">
      <ul className="flex-1 space-y-1 overflow-y-auto p-3">
        {items.map((item) => {
          const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
          return (
            <li key={item.href}>
              <Link
                href={item.href}
                title={compact ? item.label : undefined}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'flex items-center gap-3 rounded-lg px-3 py-2.5 text-[13px] font-medium transition-colors',
                  compact && 'justify-center px-0',
                  active ? 'bg-primary text-white shadow-sm' : 'text-slate-300 hover:bg-white/10 hover:text-white',
                )}
              >
                <item.icon className="h-[18px] w-[18px] shrink-0" aria-hidden />
                {compact ? <span className="sr-only">{item.label}</span> : item.label}
              </Link>
            </li>
          );
        })}
      </ul>
      <div className="p-3">
        <div className={cn('flex items-center gap-3 rounded-xl bg-white/10 p-2.5', compact && 'justify-center p-2')}>
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-white text-xs font-bold text-navy">
            {initials(user.fullName)}
          </span>
          {!compact ? (
            <div className="min-w-0 leading-tight">
              <p className="truncate text-sm font-semibold text-white">{user.fullName}</p>
              <p className="truncate text-[11px] text-slate-400">{title}</p>
            </div>
          ) : null}
        </div>
      </div>
    </nav>
  );

  return (
    <div className="flex min-h-screen flex-col bg-canvas">
      <header className="sticky top-0 z-30 flex h-[72px] items-center gap-4 border-b border-line bg-surface px-4 sm:px-6">
        <button aria-label="Open menu" className="rounded p-2 hover:bg-canvas lg:hidden" onClick={() => setDrawer(true)}>
          <Menu className="h-5 w-5" />
        </button>
        <div className="lg:w-[232px] lg:shrink-0">
          <Logo />
        </div>
        <button
          aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          className="hidden rounded p-2 text-muted hover:bg-canvas lg:block"
          onClick={toggle}
        >
          {collapsed ? <ChevronRight className="h-5 w-5" /> : <ChevronLeft className="h-5 w-5" />}
        </button>

        <form role="search" action="/patients" className="relative hidden max-w-xl flex-1 sm:block">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
          <input
            name="q"
            aria-label="Search patients"
            placeholder="Search patients, staff, hospitals..."
            disabled={!user.permissions.includes('patient:read')}
            className="h-11 w-full rounded-xl border border-line bg-canvas pl-10 pr-16 text-sm placeholder:text-muted focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20 disabled:opacity-60"
          />
          <kbd className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 rounded-md border border-line bg-surface px-1.5 py-0.5 text-[11px] text-muted">
            Ctrl + K
          </kbd>
        </form>

        <div className="ml-auto flex items-center gap-2">
          {/* There is no notification service yet, so there is no unread count or badge to show. */}
          <button aria-label="Notifications (none available)" className="relative rounded-lg p-2 text-muted hover:bg-canvas">
            <Bell className="h-5 w-5" />
          </button>
          <div className="relative">
            <button
              aria-haspopup="menu"
              aria-expanded={menu}
              onClick={() => setMenu((m) => !m)}
              className="flex items-center gap-3 rounded-xl px-2 py-1.5 hover:bg-canvas"
            >
              <span className="flex h-10 w-10 items-center justify-center rounded-full bg-navy text-xs font-bold text-white">
                {initials(user.fullName)}
              </span>
              <span className="hidden text-left leading-tight sm:block">
                <span className="block text-sm font-semibold text-ink">{user.fullName}</span>
                <span className="block text-[11px] text-muted">{title}</span>
              </span>
              <ChevronDown className="hidden h-4 w-4 text-muted sm:block" aria-hidden />
            </button>
            {menu ? (
              <div role="menu" className="absolute right-0 mt-2 w-60 rounded-xl border border-line bg-surface p-1 shadow-lg">
                <p className="truncate px-3 py-2 text-xs text-muted">{user.email}</p>
                <Link role="menuitem" href="/settings" className="block rounded-lg px-3 py-2 text-sm hover:bg-canvas" onClick={() => setMenu(false)}>
                  Profile & settings
                </Link>
                <form action={logoutAction}>
                  <button
                    role="menuitem"
                    type="submit"
                    className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm text-danger hover:bg-canvas"
                  >
                    <LogOut className="h-4 w-4" aria-hidden /> Sign out
                  </button>
                </form>
              </div>
            ) : null}
          </div>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 gap-5 p-3 sm:p-4">
        {/* Floating sidebar */}
        <aside
          className={cn(
            'sticky top-[88px] hidden h-[calc(100vh-104px)] shrink-0 transition-[width] lg:block',
            collapsed ? 'w-[72px]' : 'w-60',
          )}
        >
          {sidebar(collapsed)}
        </aside>

        {drawer ? (
          <div className="fixed inset-0 z-40 lg:hidden">
            <button aria-label="Close menu" className="absolute inset-0 bg-navy/50" onClick={() => setDrawer(false)} />
            <aside className="relative h-full w-64 p-2">
              <button
                aria-label="Close menu"
                onClick={() => setDrawer(false)}
                className="absolute right-4 top-4 z-10 rounded p-1 text-slate-300 hover:bg-white/10"
              >
                <X className="h-5 w-5" />
              </button>
              {sidebar(false)}
            </aside>
          </div>
        ) : null}

        <main className="min-w-0 flex-1 px-1 sm:px-2">{children}</main>
      </div>
    </div>
  );
}
