import type { ReactNode } from 'react';

/** Native builds have no desktop shell; the web build overrides this file (WebShell.web.tsx). */
export function WebShell({ children }: { children: ReactNode }) {
  return <>{children}</>;
}
