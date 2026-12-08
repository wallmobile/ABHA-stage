import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import type { AuthUser } from './auth.types';

export const isUnique = (e: unknown) => (e as { code?: string }).code === 'P2002';

export function tenantOf(user: AuthUser): string {
  if (!user.tenantId) throw new ForbiddenException('A hospital context is required');
  return user.tenantId;
}

export function parseIdempotencyKey(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  if (!/^[\w-]{8,100}$/.test(raw)) throw new BadRequestException('Invalid Idempotency-Key');
  return raw;
}

export const notFound = (what: string) => new NotFoundException(`${what} not found`);
