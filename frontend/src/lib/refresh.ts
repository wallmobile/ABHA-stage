import { createHash } from 'node:crypto';
import { forwardedFor } from './forwarded';
import { API_URL, type TokenPair } from './session';

/**
 * Refresh tokens are single-use: presenting one twice makes the API revoke the whole session. A page fires
 * several requests at once, so all of them must share one refresh call and its result.
 *
 * The result is remembered briefly for requests that left the browser with the old cookie. The memory is per
 * web server process: running several instances needs sticky sessions or a shared store.
 */
export type RefreshOutcome =
  | { kind: 'ok'; pair: TokenPair }
  /** The API refused the token: the session is over. */
  | { kind: 'rejected' }
  /** Rate limit, outage or network trouble: the session may still be good, so keep the cookies. */
  | { kind: 'unavailable' };

const REMEMBER_MS = 10_000;

// On globalThis so separate route bundles in one process share it.
const store = ((globalThis as { __hmsRefresh?: Map<string, Promise<RefreshOutcome>> }).__hmsRefresh ??= new Map());

async function callApi(refreshToken: string, clientAddress?: string | null): Promise<RefreshOutcome> {
  try {
    const res = await fetch(`${API_URL}/api/v1/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...forwardedFor(clientAddress) },
      body: JSON.stringify({ refreshToken }),
      cache: 'no-store',
    });
    if (res.ok) return { kind: 'ok', pair: (await res.json()) as TokenPair };
    return { kind: res.status === 401 || res.status === 400 ? 'rejected' : 'unavailable' };
  } catch {
    return { kind: 'unavailable' };
  }
}

export function refreshOnce(refreshToken: string, clientAddress?: string | null): Promise<RefreshOutcome> {
  const key = createHash('sha256').update(refreshToken).digest('hex');
  let pending = store.get(key);
  if (!pending) {
    pending = callApi(refreshToken, clientAddress).then((outcome) => {
      // A temporary failure must be retryable at once.
      if (outcome.kind === 'unavailable') store.delete(key);
      else setTimeout(() => store.delete(key), REMEMBER_MS).unref?.();
      return outcome;
    });
    store.set(key, pending);
  }
  return pending;
}

/** For tests. */
export const resetRefreshCache = () => store.clear();
