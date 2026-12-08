import { notFound } from 'next/navigation';
import { getMe, type Me } from './api';

/**
 * Server-side page guard. A user without the permission gets a 404 (same as a page that does not exist);
 * the API enforces the same rule independently on every call.
 */
export async function requirePermission(...anyOf: string[]): Promise<Me> {
  const me = await getMe();
  if (anyOf.length > 0 && !anyOf.some((p) => me.permissions.includes(p))) notFound();
  return me;
}
