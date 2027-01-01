import { Router, type Request } from 'express';
import { z } from 'zod';
import { db, tx } from '../db.js';
import { can, assertWarehouse } from '../lib/auth.js';
import { idParam, like, listQuery, paginate, parse, today } from '../lib/common.js';
import { bad, notFound } from '../lib/errors.js';
import { isValidGstin } from '../lib/gst.js';
import { D } from '../lib/money.js';

export const masters = Router();
export const UNITS = ['KG', 'G', 'L', 'ML', 'PCS', 'PKT', 'BOX', 'CTN', 'BAG', 'TIN', 'BTL', 'NOS'] as const;

const text = (max = 200) => z.string().trim().max(max);
const optional = text().optional().nullable().transform((v) => v || null);
const gstin = z.string().trim().toUpperCase().optional().nullable().transform((v) => v || null).refine((v) => !v || isValidGstin(v), 'Invalid GSTIN (check the format and check digit)');
const stateCode = z.string().regex(/^\d{2}$/, 'Select a state');
const phone = z.string().trim().regex(/^[0-9+\- ]{7,15}$/, 'Enter a valid phone number');
const email = z.string().trim().email().or(z.literal('')).optional().nullable().transform((v) => v || null);
const matchState = (b: { gstin: string | null; stateCode: string }) => !b.gstin || b.gstin.startsWith(b.stateCode);
const stateMessage = { message: 'GSTIN does not belong to the selected state', path: ['gstin'] };

/** Balances are financial information; viewing a master record alone does not reveal them. */
const seesMoney = (req: Request) => req.user.permissions.has('payment.view');

// ---- products ----
const productSchema = z.object({
  sku: text(40).min(1).toUpperCase(), name: text().min(2), barcode: optional, category: text(80).min(1), brand: optional,
  hsn: z.string().regex(/^\d{4,8}$/, 'HSN must be 4 to 8 digits'), gstRate: z.coerce.number().min(0).max(100),
  baseUnit: z.enum(UNITS), purchasePrice: z.coerce.number().min(0), sellingPrice: z.coerce.number().min(0),
  minStock: z.coerce.number().min(0).default(0), trackBatch: z.boolean().default(false), trackExpiry: z.boolean().default(false), active: z.boolean().default(true),
  units: z.array(z.object({ unit: z.enum(UNITS), factor: z.coerce.number().positive() })).default([]),
});

async function saveProduct(body: unknown, id?: number) {
  const { category, brand, units, ...data } = parse(productSchema, body);
  if (units.some((u) => u.unit === data.baseUnit)) throw bad('units: the base unit must not be repeated as an alternate unit');
  if (new Set(units.map((u) => u.unit)).size !== units.length) throw bad('units: each unit can be listed once');
  return tx(async (t) => {
    const { gstRates } = { gstRates: ((await t.setting.findUnique({ where: { key: 'gst' } }))?.value as any)?.rates as number[] | undefined };
    if (gstRates && !gstRates.includes(data.gstRate)) throw bad(`gstRate: ${data.gstRate}% is not an enabled GST rate`);
    const cat = await t.category.upsert({ where: { name: category }, create: { name: category }, update: {} });
    const br = brand ? await t.brand.upsert({ where: { name: brand }, create: { name: brand }, update: {} }) : null;
    const record = { ...data, categoryId: cat.id, brandId: br?.id ?? null };
    if (!id) return t.product.create({ data: { ...record, units: { create: units } } });
    const existing = await t.product.findUnique({ where: { id } });
    if (!existing) throw notFound('Product');
    if (existing.baseUnit !== data.baseUnit && (await t.stockBatch.count({ where: { productId: id } })))
      throw bad('baseUnit: cannot be changed once the product has stock history');
    await t.productUnit.deleteMany({ where: { productId: id } });
    return t.product.update({ where: { id }, data: { ...record, units: { create: units } } });
  });
}

const productShape = (p: any) => ({ ...p, category: p.category.name, brand: p.brand?.name ?? null });

masters.get('/products', can('masters.view'), async (req, res) => {
  const q = parse(listQuery, req.query);
  const where: any = {};
  if (q.q) where.OR = [{ name: like(q.q) }, { sku: like(q.q) }, { barcode: like(q.q) }, { category: { name: like(q.q) } }, { brand: { name: like(q.q) } }];
  if (q.status) where.active = q.status === 'active';
  const page = await paginate(db.product as any, { where, include: { category: true, brand: true, units: true }, orderBy: { name: 'asc' } }, q);
  res.json({ ...page, rows: page.rows.map(productShape) });
});

/** Product picker for document entry: price, units and saleable stock in one warehouse. */
masters.get('/products/lookup', can('masters.view'), async (req, res) => {
  const q = parse(listQuery, req.query);
  const where: any = { active: true };
  if (q.q) where.OR = [{ barcode: q.q }, { name: like(q.q) }, { sku: like(q.q) }];
  const products = await db.product.findMany({ where, include: { units: true }, take: 20, orderBy: { name: 'asc' } });
  if (q.warehouseId) assertWarehouse(req.user, q.warehouseId);
  const stock = q.warehouseId ? await db.stockBatch.groupBy({
    by: ['productId'], _sum: { qty: true },
    where: { warehouseId: q.warehouseId, damaged: false, productId: { in: products.map((p) => p.id) }, OR: [{ expiryDate: null }, { expiryDate: { gte: today() } }] },
  }) : [];
  const special = q.retailerId ? await db.retailerPrice.findMany({ where: { retailerId: q.retailerId } }) : [];
  res.json(products.map((p) => ({
    ...p,
    available: stock.find((s) => s.productId === p.id)?._sum.qty ?? 0,
    price: special.find((s) => s.productId === p.id)?.price ?? p.sellingPrice,
    // An exact barcode hit lets the scanner add the line without a click.
    exact: !!q.q && (p.barcode === q.q || p.sku === q.q.toUpperCase()),
  })));
});

masters.get('/products/meta', can('masters.view'), async (_req, res) => {
  res.json({ units: UNITS, categories: (await db.category.findMany({ orderBy: { name: 'asc' } })).map((c) => c.name), brands: (await db.brand.findMany({ orderBy: { name: 'asc' } })).map((b) => b.name) });
});
masters.post('/products', can('product.manage'), async (req, res) => { res.status(201).json(await saveProduct(req.body)); });
masters.put('/products/:id', can('product.manage'), async (req, res) => { res.json(await saveProduct(req.body, idParam(req))); });

// ---- suppliers ----
const supplierSchema = z.object({
  name: text().min(2), gstin, stateCode, contactPerson: optional, phone, email, address: text(500).min(3), city: optional,
  paymentTermDays: z.coerce.number().int().min(0).max(365).default(30), active: z.boolean().default(true),
}).refine(matchState, stateMessage);

export async function supplierBalances(ids?: number[]) {
  const where = ids ? { supplierId: { in: ids } } : {};
  const inv = await db.purchaseInvoice.groupBy({ by: ['supplierId'], where, _sum: { total: true, paid: true, returned: true } });
  const adv = await db.payment.groupBy({ by: ['supplierId'], where: { ...where, direction: 'OUT', reversedAt: null }, _sum: { unallocated: true } });
  const map = new Map<number, ReturnType<typeof D>>();
  for (const i of inv) map.set(i.supplierId, D(i._sum.total ?? 0).minus(i._sum.paid ?? 0).minus(i._sum.returned ?? 0));
  for (const a of adv) map.set(a.supplierId!, (map.get(a.supplierId!) ?? D(0)).minus(a._sum.unallocated ?? 0));
  return map;
}
export async function retailerBalances(ids?: number[]) {
  const where = ids ? { retailerId: { in: ids } } : {};
  const inv = await db.salesInvoice.groupBy({ by: ['retailerId'], where, _sum: { total: true, paid: true, credited: true } });
  const adv = await db.payment.groupBy({ by: ['retailerId'], where: { ...where, direction: 'IN', reversedAt: null }, _sum: { unallocated: true } });
  const map = new Map<number, ReturnType<typeof D>>();
  for (const i of inv) map.set(i.retailerId, D(i._sum.total ?? 0).minus(i._sum.paid ?? 0).minus(i._sum.credited ?? 0));
  for (const a of adv) map.set(a.retailerId!, (map.get(a.retailerId!) ?? D(0)).minus(a._sum.unallocated ?? 0));
  return map;
}

masters.get('/suppliers', can('masters.view'), async (req, res) => {
  const q = parse(listQuery, req.query);
  const where: any = {};
  if (q.q) where.OR = [{ name: like(q.q) }, { gstin: like(q.q) }, { phone: like(q.q) }, { city: like(q.q) }];
  if (q.status) where.active = q.status === 'active';
  const page = await paginate(db.supplier as any, { where, orderBy: { name: 'asc' } }, q);
  const bal = await supplierBalances(page.rows.map((r: any) => r.id));
  res.json({ ...page, rows: page.rows.map((r: any) => ({ ...r, ...(seesMoney(req) ? { outstanding: bal.get(r.id) ?? 0 } : {}) })) });
});
masters.post('/suppliers', can('supplier.manage'), async (req, res) => { res.status(201).json(await db.supplier.create({ data: parse(supplierSchema, req.body) })); });
masters.put('/suppliers/:id', can('supplier.manage'), async (req, res) => { res.json(await db.supplier.update({ where: { id: idParam(req) }, data: parse(supplierSchema, req.body) })); });

// ---- retailers ----
const retailerSchema = z.object({
  shopName: text().min(2), ownerName: text().min(2), gstin, stateCode, phone, email, address: text(500).min(3), city: optional,
  creditLimit: z.coerce.number().min(0).default(0), creditDays: z.coerce.number().int().min(0).max(365).default(0), active: z.boolean().default(true),
}).refine(matchState, stateMessage);

masters.get('/retailers', can('masters.view'), async (req, res) => {
  const q = parse(listQuery, req.query);
  const where: any = {};
  if (q.q) where.OR = [{ shopName: like(q.q) }, { ownerName: like(q.q) }, { gstin: like(q.q) }, { phone: like(q.q) }, { city: like(q.q) }];
  if (q.status) where.active = q.status === 'active';
  const page = await paginate(db.retailer as any, { where, orderBy: { shopName: 'asc' } }, q);
  const bal = await retailerBalances(page.rows.map((r: any) => r.id));
  res.json({ ...page, rows: page.rows.map((r: any) => ({ ...r, ...(seesMoney(req) ? { outstanding: bal.get(r.id) ?? 0 } : {}) })) });
});
masters.post('/retailers', can('retailer.manage'), async (req, res) => { res.status(201).json(await db.retailer.create({ data: parse(retailerSchema, req.body) })); });
masters.put('/retailers/:id', can('retailer.manage'), async (req, res) => { res.json(await db.retailer.update({ where: { id: idParam(req) }, data: parse(retailerSchema, req.body) })); });

masters.get('/retailers/:id', can('masters.view'), async (req, res) => {
  const id = idParam(req);
  const retailer = await db.retailer.findUnique({ where: { id }, include: { prices: { include: { product: true } } } });
  if (!retailer) throw notFound('Retailer');
  res.json({ ...retailer, ...(seesMoney(req) ? { outstanding: (await retailerBalances([id])).get(id) ?? 0 } : {}) });
});
masters.put('/retailers/:id/prices/:productId', can('retailer.manage'), async (req, res) => {
  const retailerId = idParam(req), productId = idParam(req, 'productId');
  const { price } = parse(z.object({ price: z.coerce.number().positive() }), req.body);
  res.json(await db.retailerPrice.upsert({ where: { retailerId_productId: { retailerId, productId } }, create: { retailerId, productId, price }, update: { price } }));
});
masters.delete('/retailers/:id/prices/:productId', can('retailer.manage'), async (req, res) => {
  await db.retailerPrice.deleteMany({ where: { retailerId: idParam(req), productId: idParam(req, 'productId') } });
  res.json({ ok: true });
});

// ---- warehouses ----
const warehouseSchema = z.object({
  code: text(10).min(1).toUpperCase(), name: text().min(2), address: text(500).min(3), city: optional, stateCode,
  managerName: optional, contactPhone: optional, active: z.boolean().default(true),
});

// Names are visible to everyone (transfer destinations); `accessible` marks the user's own.
masters.get('/warehouses', async (req, res) => {
  const q = parse(listQuery.extend({ pageSize: z.coerce.number().int().positive().max(500).default(100) }), req.query);
  const where: any = {};
  if (q.q) where.OR = [{ name: like(q.q) }, { code: like(q.q) }, { city: like(q.q) }];
  if (q.status) where.active = q.status === 'active';
  const page = await paginate(db.warehouse as any, { where, orderBy: { name: 'asc' } }, q);
  res.json({ ...page, rows: page.rows.map((w: any) => ({ ...w, accessible: req.user.allWarehouses || req.user.warehouseIds.includes(w.id) })) });
});
masters.post('/warehouses', can('warehouse.manage'), async (req, res) => { res.status(201).json(await db.warehouse.create({ data: parse(warehouseSchema, req.body) })); });
masters.put('/warehouses/:id', can('warehouse.manage'), async (req, res) => {
  const id = idParam(req), data = parse(warehouseSchema, req.body);
  assertWarehouse(req.user, id);
  if (!data.active && (await db.stockBatch.count({ where: { warehouseId: id, qty: { gt: 0 } } }))) throw bad('Move or clear the stock before deactivating this warehouse.');
  res.json(await db.warehouse.update({ where: { id }, data }));
});
