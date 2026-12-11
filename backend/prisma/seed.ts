import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client';
import { hashPassword } from '../src/auth/password';
import { seedRolesAndPermissions } from '../src/seed/seed-core';

// Credentials come from the environment only; nothing is hard-coded or committed.
//   SEED_SUPERADMIN_EMAIL / SEED_SUPERADMIN_PASSWORD   (required)
//   SEED_DEMO=true + SEED_DEMO_PASSWORD                (optional synthetic demo tenant)
async function main() {
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
  try {
    await seedRolesAndPermissions(prisma);

    const email = process.env.SEED_SUPERADMIN_EMAIL?.toLowerCase();
    const password = process.env.SEED_SUPERADMIN_PASSWORD;
    if (!email || !password) throw new Error('SEED_SUPERADMIN_EMAIL and SEED_SUPERADMIN_PASSWORD are required');
    if (password.length < 12) throw new Error('SEED_SUPERADMIN_PASSWORD must be at least 12 characters');

    const superRole = await prisma.role.findFirstOrThrow({ where: { tenantId: null, name: 'SUPER_ADMIN' } });
    const existing = await prisma.user.findFirst({ where: { tenantId: null, email } });
    if (!existing) {
      await prisma.user.create({
        data: {
          email,
          fullName: 'Platform Super Admin',
          passwordHash: await hashPassword(password),
          roles: { create: { roleId: superRole.id } },
        },
      });
      console.log(`Created Super Admin ${email}`);
    } else {
      console.log(`Super Admin ${email} already exists (password not changed)`);
    }

    if (process.env.SEED_DEMO === 'true') {
      const demoPw = process.env.SEED_DEMO_PASSWORD;
      if (!demoPw || demoPw.length < 12) throw new Error('SEED_DEMO_PASSWORD (>= 12 chars) is required when SEED_DEMO=true');
      const tenant = await prisma.tenant.upsert({
        where: { code: 'demo-hospital' },
        update: {},
        create: { name: 'Demo Hospital (synthetic)', code: 'demo-hospital' },
      });
      const facility = await prisma.facility.upsert({
        where: { tenantId_code: { tenantId: tenant.id, code: 'MAIN' } },
        update: {},
        create: { tenantId: tenant.id, code: 'MAIN', name: 'Main Campus' },
      });
      const staff = [
        ['admin@demo.test', 'Demo Hospital Admin', 'HOSPITAL_ADMIN'],
        ['doctor@demo.test', 'Dr. Demo Doctor', 'DOCTOR'],
        ['reception@demo.test', 'Demo Receptionist', 'RECEPTIONIST'],
        ['nurse@demo.test', 'Demo Nurse', 'NURSE'],
        ['lab@demo.test', 'Demo Lab Technician', 'LAB_STAFF'],
        ['pharmacy@demo.test', 'Demo Pharmacist', 'PHARMACIST'],
        ['billing@demo.test', 'Demo Billing Clerk', 'BILLING_STAFF'],
      ] as const;
      const passwordHash = await hashPassword(demoPw);
      for (const [mail, fullName, roleName] of staff) {
        if (await prisma.user.findFirst({ where: { tenantId: tenant.id, email: mail } })) continue;
        const role = await prisma.role.findFirstOrThrow({ where: { tenantId: null, name: roleName } });
        await prisma.user.create({
          data: {
            tenantId: tenant.id,
            email: mail,
            fullName,
            passwordHash,
            roles: { create: { roleId: role.id } },
            facilities: { create: { facilityId: facility.id } },
          },
        });
      }
      // Demo doctor works Mon-Fri mornings at the main campus (15-minute slots).
      const doctor = await prisma.user.findFirstOrThrow({ where: { tenantId: tenant.id, email: 'doctor@demo.test' } });
      if (!(await prisma.doctorSchedule.count({ where: { doctorId: doctor.id } }))) {
        await prisma.doctorSchedule.createMany({
          data: [1, 2, 3, 4, 5].map((dayOfWeek) => ({
            tenantId: tenant.id, facilityId: facility.id, doctorId: doctor.id,
            dayOfWeek, startMinute: 9 * 60, endMinute: 13 * 60, slotMinutes: 15,
          })),
        });
      }
      // Obviously synthetic patients only.
      const creator = await prisma.user.findFirstOrThrow({ where: { tenantId: tenant.id, email: 'reception@demo.test' } });
      if (!(await prisma.patient.count({ where: { tenantId: tenant.id } }))) {
        const demoPatients = [
          ['Test Patient Alpha', '1980-01-15', 'FEMALE', '+919000000001'],
          ['Test Patient Bravo', '1992-06-30', 'MALE', '+919000000002'],
          ['Test Patient Charlie', '2015-11-02', 'OTHER', '+919000000003'],
        ] as const;
        for (const [i, [fullName, dob, gender, phone]] of demoPatients.entries()) {
          await prisma.patient.create({
            data: {
              tenantId: tenant.id, uhid: `UH${String(i + 1).padStart(7, '0')}`, fullName,
              fullNameNormalized: fullName.toLowerCase(), dateOfBirth: new Date(`${dob}T00:00:00Z`),
              gender, phone, registeredFacilityId: facility.id, createdById: creator.id,
            },
          });
        }
        await prisma.uhidSequence.upsert({ where: { tenantId: tenant.id }, update: { lastValue: 3 }, create: { tenantId: tenant.id, lastValue: 3 } });
      }
      // Synthetic pharmacy catalogue and stock so dispensing can be tried straight away.
      if (!(await prisma.inventoryItem.count({ where: { tenantId: tenant.id } }))) {
        const nextYear = new Date();
        nextYear.setUTCFullYear(nextYear.getUTCFullYear() + 1);
        const expiry = new Date(`${nextYear.toISOString().slice(0, 10)}T00:00:00Z`);
        const catalogue = [
          ['Paracetamol', '500 mg', 'Tablet', 200, 50, 200],
          ['Amoxicillin', '500 mg', 'Capsule', 120, 30, 800],
          ['Cetirizine', '10 mg', 'Tablet', 150, 40, 300],
        ] as const;
        for (const [name, strength, form, qty, reorderLevel, unitPrice] of catalogue) {
          const item = await prisma.inventoryItem.create({
            data: { tenantId: tenant.id, name, strength, form, unit: 'tablet', reorderLevel, unitPrice },
          });
          const batch = await prisma.stockBatch.create({
            data: { tenantId: tenant.id, facilityId: facility.id, inventoryItemId: item.id, batchNumber: 'DEMO-001', expiryDate: expiry, quantityOnHand: qty },
          });
          await prisma.stockMovement.create({
            data: { tenantId: tenant.id, facilityId: facility.id, batchId: batch.id, type: 'RECEIPT', quantityDelta: qty, reason: 'Demo seed', actorId: creator.id },
          });
        }
      }
      console.log('Seeded synthetic demo tenant "demo-hospital"');
    }

    // Optional TechOTD hospital for the ABDM mock-mode demo: tenant, main campus, one user per role,
    // the doctor's weekly schedule, the facility mapping and the OPD1 scan-and-share counter.
    //   SEED_TECHOTD=true + SEED_TECHOTD_PASSWORD (>= 12 chars)
    //   SEED_TECHOTD_HIP_ID  facility id for the mapping; default TECHOTD-MOCK-01 is a placeholder, NOT a real
    //                        Health Facility Registry id, so only use it while ABDM_MODE=mock.
    if (process.env.SEED_TECHOTD === 'true') {
      const pw = process.env.SEED_TECHOTD_PASSWORD;
      if (!pw || pw.length < 12) throw new Error('SEED_TECHOTD_PASSWORD (>= 12 chars) is required when SEED_TECHOTD=true');
      const hipId = process.env.SEED_TECHOTD_HIP_ID ?? 'TECHOTD-MOCK-01';
      const tenant = await prisma.tenant.upsert({
        where: { code: 'techotd-hospital' },
        update: {},
        create: { name: 'TechOTD Hospital', code: 'techotd-hospital' },
      });
      const facility = await prisma.facility.upsert({
        where: { tenantId_code: { tenantId: tenant.id, code: 'MAIN' } },
        update: {},
        create: { tenantId: tenant.id, code: 'MAIN', name: 'Main Campus' },
      });
      const staff = [
        ['admin', 'Hospital Admin', 'HOSPITAL_ADMIN'],
        ['doctor', 'Dr. Doctor', 'DOCTOR'],
        ['reception', 'Receptionist', 'RECEPTIONIST'],
        ['nurse', 'Nurse', 'NURSE'],
        ['lab', 'Lab Technician', 'LAB_STAFF'],
        ['pharmacy', 'Pharmacist', 'PHARMACIST'],
        ['billing', 'Billing Clerk', 'BILLING_STAFF'],
      ] as const;
      const passwordHash = await hashPassword(pw);
      for (const [name, fullName, roleName] of staff) {
        const mail = `${name}@techotd.test`;
        if (await prisma.user.findFirst({ where: { tenantId: tenant.id, email: mail } })) continue;
        const role = await prisma.role.findFirstOrThrow({ where: { tenantId: null, name: roleName } });
        await prisma.user.create({
          data: {
            tenantId: tenant.id, email: mail, fullName, passwordHash,
            roles: { create: { roleId: role.id } },
            facilities: { create: { facilityId: facility.id } },
          },
        });
      }
      const doctor = await prisma.user.findFirstOrThrow({ where: { tenantId: tenant.id, email: 'doctor@techotd.test' } });
      if (!(await prisma.doctorSchedule.count({ where: { doctorId: doctor.id } }))) {
        await prisma.doctorSchedule.createMany({
          data: [1, 2, 3, 4, 5].map((dayOfWeek) => ({
            tenantId: tenant.id, facilityId: facility.id, doctorId: doctor.id,
            dayOfWeek, startMinute: 9 * 60, endMinute: 13 * 60, slotMinutes: 15,
          })),
        });
      }
      // Facility mapping is a platform action, so it is recorded against the super admin. An existing mapping is kept.
      const platformAdmin = await prisma.user.findFirstOrThrow({ where: { tenantId: null, email } });
      if (!(await prisma.abdmFacility.findUnique({ where: { facilityId: facility.id } }))) {
        await prisma.abdmFacility.create({ data: { tenantId: tenant.id, facilityId: facility.id, hipId, configuredBy: platformAdmin.id } });
      }
      await prisma.abdmCounter.upsert({
        where: { facilityId_code: { facilityId: facility.id, code: 'OPD1' } },
        update: {},
        create: { tenantId: tenant.id, facilityId: facility.id, code: 'OPD1', name: 'OPD Counter 1' },
      });
      console.log('Seeded hospital "techotd-hospital" (7 users, doctor schedule, facility mapping, counter OPD1)');
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e.message ?? e);
  process.exit(1);
});
