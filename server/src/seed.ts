// Installs what the system needs to run: chart of accounts, role permissions, settings and the first Super Admin.
import 'dotenv/config';
import bcrypt from 'bcryptjs';
import { pathToFileURL } from 'node:url';
import type { Role } from '@prisma/client';
import { db } from './db.js';
import { DEFAULT_SETTINGS } from './lib/common.js';
import { DEFAULT_ROLE_PERMISSIONS } from './lib/permissions.js';
import { EXPENSE_ACCOUNTS, SYSTEM_ACCOUNTS } from './services/accounting.js';

export async function seed(email: string, password: string) {
  for (const [code, name, type, money] of SYSTEM_ACCOUNTS)
    await db.account.upsert({ where: { code }, create: { code, name, type, system: true, isCash: money === 'cash', isBank: money === 'bank' }, update: {} });
  for (const [code, name] of EXPENSE_ACCOUNTS) await db.account.upsert({ where: { code }, create: { code, name, type: 'EXPENSE' }, update: {} });
  if (!(await db.rolePermission.count()))
    await db.rolePermission.createMany({ data: Object.entries(DEFAULT_ROLE_PERMISSIONS).flatMap(([role, perms]) => perms.map((permission) => ({ role: role as Role, permission }))) });
  for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) await db.setting.upsert({ where: { key }, create: { key, value }, update: {} });
  if (!(await db.user.count({ where: { role: 'SUPER_ADMIN' } }))) {
    if (password.length < 8) throw new Error('Set ADMIN_PASSWORD (8 characters or more) in .env before seeding.');
    await db.user.create({ data: { name: 'Super Admin', email: email.toLowerCase(), passwordHash: await bcrypt.hash(password, 12), role: 'SUPER_ADMIN', allWarehouses: true } });
    console.log(`Super Admin created: ${email}`);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  await seed(process.env.ADMIN_EMAIL ?? 'admin@example.com', process.env.ADMIN_PASSWORD ?? '');
  await db.$disconnect();
}
