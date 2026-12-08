import type { PrismaClient } from '../generated/prisma/client';
import { PERMISSIONS, ROLES, ROLE_PERMISSIONS } from '../common/permissions';

/** Idempotently mirrors the in-code permission matrix into the database. */
export async function seedRolesAndPermissions(prisma: PrismaClient) {
  const keys = Object.values(PERMISSIONS);
  for (const key of keys) {
    await prisma.permission.upsert({ where: { key }, update: {}, create: { key } });
  }
  const perms = await prisma.permission.findMany();
  const permId = new Map(perms.map((p) => [p.key, p.id]));

  for (const name of ROLES) {
    let role = await prisma.role.findFirst({ where: { tenantId: null, name } });
    if (!role) role = await prisma.role.create({ data: { tenantId: null, name, isSystem: true } });
    const wanted = new Set(ROLE_PERMISSIONS[name].map((k) => permId.get(k)!));
    await prisma.rolePermission.deleteMany({ where: { roleId: role.id, permissionId: { notIn: [...wanted] } } });
    await prisma.rolePermission.createMany({
      data: [...wanted].map((permissionId) => ({ roleId: role.id, permissionId })),
      skipDuplicates: true,
    });
  }
}
