import type { Prisma } from '../generated/prisma/client';

export const normalizeName = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();

/** Next hospital-internal patient id. The row lock taken by the update keeps concurrent callers distinct. */
export async function mintUhid(tx: Prisma.TransactionClient, tenantId: string) {
  await tx.uhidSequence.createMany({ data: [{ tenantId, lastValue: 0 }], skipDuplicates: true });
  const seq = await tx.uhidSequence.update({ where: { tenantId }, data: { lastValue: { increment: 1 } } });
  return `UH${String(seq.lastValue).padStart(7, '0')}`;
}
