import { Router } from 'express';
import { z } from 'zod';
import { db } from '../db.js';
import { assertWarehouse, can, warehouseFilter } from '../lib/auth.js';
import { idParam, like, listQuery, paginate, parse, today } from '../lib/common.js';
import { notFound } from '../lib/errors.js';
import { vehicleNumber } from '../lib/vehicle.js';

export const vehicles = Router();

const optional = (max = 80) => z.string().trim().max(max).optional().nullable().transform((v) => v || null);
const expiry = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter a valid date').or(z.literal('')).optional().nullable().transform((v) => (v ? new Date(v) : null));
const schema = z.object({
  number: z.string().transform(vehicleNumber).pipe(z.string().regex(/^[A-Z0-9]{4,12}$/, 'Enter a valid registration number')),
  type: z.enum(['LORRY', 'MINI_TRUCK', 'TEMPO', 'PICKUP', 'THREE_WHEELER', 'TWO_WHEELER']),
  make: optional(), capacityKg: z.coerce.number().int().positive().max(100000).optional().nullable().transform((v) => v ?? null),
  warehouseId: z.coerce.number().int().positive(), driverName: optional(), driverPhone: optional(15),
  insuranceExpiry: expiry, fitnessExpiry: expiry, permitExpiry: expiry, pucExpiry: expiry, active: z.boolean().default(true),
});
const DOCUMENTS = [['insuranceExpiry', 'Insurance'], ['fitnessExpiry', 'Fitness'], ['permitExpiry', 'Permit'], ['pucExpiry', 'PUC']] as const;

vehicles.get('/vehicles', can('masters.view', 'delivery.view', 'transfer.view'), async (req, res) => {
  const q = parse(listQuery.extend({ pageSize: z.coerce.number().int().positive().max(500).default(20) }), req.query);
  const where: any = { warehouseId: warehouseFilter(req.user, q.warehouseId) };
  if (q.q) where.OR = [{ number: like(vehicleNumber(q.q)) }, { driverName: like(q.q) }, { make: like(q.q) }];
  if (q.status) where.active = q.status === 'active';
  const page = await paginate(db.vehicle as any, { where, include: { warehouse: true }, orderBy: { number: 'asc' } }, q);

  // A vehicle is out while a challan carrying it is dispatched, or a transfer is in transit.
  const out = new Map<string, string>();
  for (const d of await db.delivery.findMany({ where: { status: 'DISPATCHED' }, select: { number: true, vehicleNo: true } })) out.set(vehicleNumber(d.vehicleNo ?? ''), d.number);
  for (const t of await db.stockTransfer.findMany({ where: { status: 'IN_TRANSIT' }, select: { number: true, vehicleNo: true } })) out.set(vehicleNumber(t.vehicleNo ?? ''), t.number);

  const soon = new Date(today().getTime() + 30 * 86_400_000);
  res.json({
    ...page,
    rows: page.rows.map(({ warehouse, ...v }: any) => ({
      ...v,
      warehouseName: warehouse.name,
      onTrip: out.get(v.number) ?? null,
      ...Object.fromEntries(DOCUMENTS.map(([key]) => [key, v[key]?.toISOString().slice(0, 10) ?? null])),
      alerts: DOCUMENTS.filter(([key]) => v[key] && v[key] <= soon).map(([key, name]) => `${name} ${v[key] < today() ? 'expired' : 'due soon'}`),
    })),
  });
});

vehicles.post('/vehicles', can('delivery.manage'), async (req, res) => {
  const data = parse(schema, req.body);
  assertWarehouse(req.user, data.warehouseId);
  res.status(201).json(await db.vehicle.create({ data }));
});

vehicles.put('/vehicles/:id', can('delivery.manage'), async (req, res) => {
  const id = idParam(req), data = parse(schema, req.body);
  const existing = await db.vehicle.findUnique({ where: { id } });
  if (!existing) throw notFound('Vehicle');
  assertWarehouse(req.user, existing.warehouseId, data.warehouseId);
  res.json(await db.vehicle.update({ where: { id }, data }));
});
