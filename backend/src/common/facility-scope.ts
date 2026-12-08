import { ForbiddenException, NotFoundException } from '@nestjs/common';
import type { PrismaService } from '../prisma/prisma.service';
import type { AuthUser } from './auth.types';

/**
 * Loads a facility the caller may operate in.
 * - Must belong to the caller's tenant (otherwise 404, indistinguishable from missing).
 * - Hospital admins act tenant-wide; everyone else must be assigned to the facility (otherwise 403).
 */
export async function requireFacility(prisma: PrismaService, user: AuthUser, facilityId: string) {
  if (!user.tenantId) throw new ForbiddenException('A hospital context is required');
  const facility = await prisma.facility.findFirst({
    where: { id: facilityId, tenantId: user.tenantId, deletedAt: null, isActive: true },
  });
  if (!facility) throw new NotFoundException('Facility not found');
  if (!user.roles.includes('HOSPITAL_ADMIN') && !user.facilityIds.includes(facilityId)) {
    throw new ForbiddenException('You are not assigned to this facility');
  }
  return facility;
}

export const canAccessFacility = (user: AuthUser, facilityId: string) =>
  user.roles.includes('HOSPITAL_ADMIN') || user.facilityIds.includes(facilityId);
