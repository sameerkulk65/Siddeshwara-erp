import bcrypt from 'bcryptjs';
import { Router } from 'express';
import path from 'node:path';
import { z } from 'zod';
import { Role } from '@prisma/client';
import { config } from '../config.js';
import { db, tx } from '../db.js';
import { can } from '../lib/auth.js';
import { listBackups, runBackup } from '../lib/backup.js';
import { dateRange, getSettings, idParam, like, listQuery, paginate, parse } from '../lib/common.js';
import { bad, forbidden, notFound } from '../lib/errors.js';
import { isValidGstin } from '../lib/gst.js';
import { DEFAULT_ROLE_PERMISSIONS, PERMISSIONS } from '../lib/permissions.js';
import { passwordRule } from './auth.js';

export const admin = Router();

const userSchema = z.object({
  name: z.string().trim().min(2).max(100), email: z.string().email().transform((e) => e.toLowerCase()),
  role: z.nativeEnum(Role), active: z.boolean().default(true), allWarehouses: z.boolean().default(false),
  warehouseIds: z.array(z.number().int()).default([]), password: passwordRule.optional().or(z.literal('').transform(() => undefined)),
});
const select = { id: true, name: true, email: true, role: true, active: true, allWarehouses: true, lastLoginAt: true, warehouses: { select: { warehouseId: true } } };

admin.get('/users', can('users.manage'), async (req, res) => {
  const q = parse(listQuery, req.query);
  const where = q.q ? { OR: [{ name: like(q.q) }, { email: like(q.q) }] } : {};
  const page = await paginate(db.user as any, { where, select, orderBy: { name: 'asc' } }, q);
  res.json({ ...page, rows: page.rows.map((u: any) => ({ ...u, warehouseIds: u.warehouses.map((w: any) => w.warehouseId) })) });
});

/** Only a Super Admin may create or modify a Super Admin. */
const guard = (actor: Role, ...roles: Role[]) => { if (actor !== 'SUPER_ADMIN' && roles.includes('SUPER_ADMIN')) throw forbidden('Only a Super Admin can manage Super Admin accounts.'); };

admin.post('/users', can('users.manage'), async (req, res) => {
  const { warehouseIds, password, ...data } = parse(userSchema, req.body);
  guard(req.user.role, data.role);
  if (!password) throw bad('password: required for a new user');
  const u = await db.user.create({ data: { ...data, passwordHash: await bcrypt.hash(password, 12), warehouses: { create: warehouseIds.map((warehouseId) => ({ warehouseId })) } }, select });
  res.status(201).json(u);
});

admin.put('/users/:id', can('users.manage'), async (req, res) => {
  const id = idParam(req);
  const { warehouseIds, password, ...data } = parse(userSchema, req.body);
  const existing = await db.user.findUnique({ where: { id } });
  if (!existing) throw notFound('User');
  guard(req.user.role, existing.role, data.role);
  if (id === req.user.id && (!data.active || data.role !== existing.role)) throw bad('You cannot deactivate yourself or change your own role.');
  const passwordHash = password ? await bcrypt.hash(password, 12) : undefined;
  const u = await tx(async (t) => {
    await t.userWarehouse.deleteMany({ where: { userId: id } });
    return t.user.update({
      where: { id },
      data: { ...data, passwordHash, lockedUntil: null, failedLogins: 0, ...(passwordHash || !data.active ? { tokenVersion: { increment: 1 } } : {}), warehouses: { create: warehouseIds.map((warehouseId) => ({ warehouseId })) } },
      select,
    });
  });
  res.json(u);
});

admin.get('/roles', can('users.manage'), async (_req, res) => {
  const rows = await db.rolePermission.findMany();
  res.json({
    permissions: PERMISSIONS,
    roles: Object.values(Role).map((role) => ({ role, permissions: role === 'SUPER_ADMIN' ? [...PERMISSIONS] : rows.filter((r) => r.role === role).map((r) => r.permission) })),
    defaults: DEFAULT_ROLE_PERMISSIONS,
  });
});

admin.put('/roles/:role', can('users.manage'), async (req, res) => {
  const role = parse(z.nativeEnum(Role), req.params.role);
  const { permissions } = parse(z.object({ permissions: z.array(z.enum(PERMISSIONS)) }), req.body);
  if (role === 'SUPER_ADMIN') throw bad('Super Admin always has every permission.');
  if (role === req.user.role) throw bad('You cannot change the permissions of your own role.');
  if (req.user.role !== 'SUPER_ADMIN' && permissions.some((p) => !req.user.permissions.has(p))) throw forbidden('You cannot grant a permission you do not hold.');
  await tx(async (t) => {
    await t.rolePermission.deleteMany({ where: { role } });
    await t.rolePermission.createMany({ data: permissions.map((permission) => ({ role, permission })) });
  });
  res.json({ ok: true });
});

// Every signed-in user needs the company name, GST rates and invoice defaults.
admin.get('/settings', async (_req, res) => { res.json(await getSettings()); });

const settingsSchema = z.object({
  company: z.object({
    name: z.string().min(2), gstin: z.string().toUpperCase().refine((g) => !g || isValidGstin(g), 'Invalid GSTIN'),
    stateCode: z.string().regex(/^\d{2}$/), address: z.string(), city: z.string(), phone: z.string(), email: z.string(), bankDetails: z.string(), upiId: z.string(),
  }),
  invoice: z.object({ prefix: z.string().regex(/^[A-Z0-9-]{1,4}$/, '1 to 4 capital letters or digits'), terms: z.string(), footer: z.string(), priceInclusive: z.boolean(), roundOff: z.boolean() }),
  gst: z.object({ rates: z.array(z.number().min(0).max(100)).min(1), eInvoiceEnabled: z.boolean(), eWayBillThreshold: z.number().min(0) }),
  backup: z.object({ enabled: z.boolean(), time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/), retentionDays: z.number().int().min(1).max(3650) }),
  inventory: z.object({ expiryAlertDays: z.number().int().min(1).max(365) }),
}).partial();

admin.put('/settings', can('settings.manage'), async (req, res) => {
  const body = parse(settingsSchema, req.body);
  for (const [key, value] of Object.entries(body))
    await db.setting.upsert({ where: { key }, create: { key, value: value as any }, update: { value: value as any } });
  res.json(await getSettings());
});

admin.get('/audit', can('audit.view'), async (req, res) => {
  const q = parse(listQuery, req.query);
  const range = dateRange(q);
  const where: any = {};
  if (q.q) where.OR = [{ userName: like(q.q) }, { entity: like(q.q) }, { action: like(q.q) }];
  if (range) where.createdAt = { gte: q.from, lt: q.to ? new Date(q.to.getTime() + 86400000) : undefined };
  res.json(await paginate(db.auditLog as any, { where, orderBy: { id: 'desc' } }, q));
});

admin.get('/backups', can('settings.manage'), async (_req, res) => { res.json(await listBackups()); });
admin.post('/backups', can('settings.manage'), async (_req, res) => { res.status(201).json({ name: await runBackup() }); });
admin.get('/backups/:name', can('settings.manage'), async (req, res) => {
  const file = (await listBackups()).find((f) => f.name === req.params.name);
  if (!file) throw notFound('Backup');
  res.download(path.resolve(config.backupDir, file.name));
});
