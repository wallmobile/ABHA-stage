/**
 * Turns the configured CORS list into a matcher. Entries are exact origins, except that a trailing `:*`
 * lets any port through for that exact scheme and host (e.g. `http://localhost:*`), which is what local
 * dev servers need because their port changes whenever another process already holds it.
 * Anything not listed is refused; there is no catch-all wildcard.
 */
export function buildOriginMatcher(entries: string[]): (origin: string | undefined) => boolean {
  const exact = new Set<string>();
  const anyPort: string[] = [];
  for (const raw of entries) {
    const entry = raw.trim().replace(/\/$/, '');
    if (!entry) continue;
    if (entry.endsWith(':*')) anyPort.push(entry.slice(0, -2));
    else exact.add(entry);
  }
  return (origin) => {
    if (!origin) return false;
    if (exact.has(origin)) return true;
    return anyPort.some((base) => new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:\\d{1,5}$`).test(origin));
  };
}
