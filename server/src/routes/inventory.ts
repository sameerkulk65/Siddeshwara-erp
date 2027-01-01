import { Router } from 'express';
import { z } from 'zod';
import { db, tx, type Tx } from '../db.js';
import { assertWarehouse, can, warehouseFilter, type AuthUser } from '../lib/auth.js';
import { addDays, dateRange, docDate, getSettings, idParam, like, listQuery, nextNumber, paginate, parse, today, zDate } from '../lib/common.js';
import { decorate, decorateOne } from '../lib/decorate.js';
import { bad, notFound } from '../lib/errors.js';
import { D, r3, r6 } from '../lib/money.js';
import { ACC, post } from '../services/accounting.js';
import { addStock, issueStock, layerValue, resolveUnit, takeFromBatch } from '../services/inventory.js';
import { createTransfer, decideTransfer, dispatchTransfer, receiveTransfer } from '../services/transfers.js';
import { stockSummary } from '../reports/stock.js';

export const inventory = Router();

inventory.get('/inventory/stock', can('inventory.view'), async (req, res) => {
  const q = parse(listQuery, req.query);
  let rows = await stockSummary({ warehouseId: warehouseFilter(req.user, q.warehouseId), q: q.q });
  if (q.status === 'low') rows = rows.filter((r) => r.low);
  res.json({ rows: rows.slice((q.page - 1) * q.pageSize, q.page * q.pageSize), total: rows.length, page: q.page, pageSize: q.pageSize });
});

inventory.get('/inventory/batches', can('inventory.view'), async (req, res) => {
  const q = parse(listQuery, req.query);
  const where: any = { qty: { gt: 0 }, warehouseId: warehouseFilter(req.user, q.warehouseId), productId: q.productId };
  if (q.q) where.OR = [{ batchNo: like(q.q) }, { product: { name: like(q.q) } }, { product: { sku: like(q.q) } }];
  if (q.status === 'damaged') where.damaged = true;
  if (q.status === 'saleable') where.damaged = false;
  if (q.status === 'expiring') where.expiryDate = { lte: addDays(today(), (await getSettings()).inventory.expiryAlertDays) };
  const page = await paginate(db.stockBatch as any, { where, include: { product: true }, orderBy: [{ expiryDate: { sort: 'asc', nulls: 'last' } }, { receivedAt: 'asc' }] }, q);
  res.json({ ...page, rows: (await decorate(page.rows as any[])).map((b) => ({ ...b, productName: b.product.name, unit: b.product.baseUnit, value: b.qty.times(b.unitCost).toDecimalPlaces(2), expired: !!b.expiryDate && b.expiryDate < today() })) });
});

inventory.get('/inventory/movements', can('inventory.view'), async (req, res) => {
  const q = parse(listQuery, req.query);
  const where: any = { warehouseId: warehouseFilter(req.user, q.warehouseId), productId: q.productId, date: dateRange(q) };
  if (q.status) where.type = q.status;
  if (q.q) where.OR = [{ refNo: like(q.q) }, { batch: { product: { name: like(q.q) } } }];
  const page = await paginate(db.stockMovement as any, { where, include: { batch: { include: { product: true } } }, orderBy: { id: 'desc' } }, q);
  res.json({ ...page, rows: (await decorate(page.rows as any[])).map((m) => ({ ...m, productName: m.batch.product.name, unit: m.batch.product.baseUnit, batchNo: m.batch.batchNo })) });
});

const adjustSchema = z.object({
  type: z.enum(['OPENING', 'IN', 'OUT', 'DAMAGE', 'WRITE_OFF']), warehouseId: z.number().int(), productId: z.number().int(),
  unit: z.string(), qty: z.coerce.number().positive(), batchId: z.number().int().optional(), batchNo: z.string().trim().max(40).optional(),
  expiryDate: zDate.optional(), unitCost: z.coerce.number().min(0).optional(), reason: z.string().trim().min(3).max(300), date: zDate.optional(),
});

export async function adjustStock(t: Tx, user: AuthUser, input: z.output<typeof adjustSchema>) {
  assertWarehouse(user, input.warehouseId);
  const date = docDate(input.date);
  const { product, factor, baseQty } = await resolveUnit(t, input.productId, input.unit, D(input.qty));
  const refNo = await nextNumber(t, 'ADJ', date);
  const ref = { refType: 'ADJUSTMENT', refNo, note: input.reason, userId: user.id, date };
  const journal = (narration: string, debit: string, credit: string, value: ReturnType<typeof D>) =>
    post(t, { date, narration: `${refNo} ${narration}: ${product.name}. ${input.reason}`, refType: 'ADJUSTMENT', warehouseId: input.warehouseId, userId: user.id, lines: [{ code: debit, debit: value }, { code: credit, credit: value }] });

  if (input.type === 'OPENING' || input.type === 'IN') {
    if (input.unitCost === undefined) throw bad(`unitCost: enter the cost per ${input.unit}`);
    if (product.trackExpiry && !input.expiryDate) throw bad('expiryDate: required for this product');
    if (product.trackBatch && !input.batchNo) throw bad('batchNo: required for this product');
    const unitCost = r6(D(input.unitCost).div(factor));
    await addStock(t, { productId: product.id, warehouseId: input.warehouseId, batchNo: input.batchNo || refNo, expiryDate: input.expiryDate, unitCost, qty: baseQty },
      { ...ref, type: input.type === 'OPENING' ? 'OPENING' : 'ADJUSTMENT_IN' });
    await journal(input.type === 'OPENING' ? 'Opening stock' : 'Stock gain', ACC.INVENTORY, input.type === 'OPENING' ? ACC.CAPITAL : ACC.STOCK_LOSS, layerValue([{ qty: baseQty, unitCost }]));
    return { number: refNo };
  }

  const take = async (damaged: boolean, type: 'ADJUSTMENT_OUT' | 'DAMAGE_OUT' | 'WRITE_OFF') => {
    if (!input.batchId) return issueStock(t, { productId: product.id, warehouseId: input.warehouseId, qty: baseQty, damaged }, { ...ref, type });
    const b = await t.stockBatch.findUnique({ where: { id: input.batchId } });
    if (!b || b.productId !== product.id || b.warehouseId !== input.warehouseId) throw bad('The batch does not match the product and warehouse.');
    if (type === 'DAMAGE_OUT' && b.damaged) throw bad('This stock is already marked damaged.');
    return [await takeFromBatch(t, b.id, baseQty, { ...ref, type })];
  };

  if (input.type === 'DAMAGE') {
    // Moving to damaged stock keeps the value on the books until it is written off.
    for (const a of await take(false, 'DAMAGE_OUT'))
      await addStock(t, { productId: product.id, warehouseId: input.warehouseId, batchNo: a.batchNo, expiryDate: a.expiryDate, unitCost: a.unitCost, qty: r3(a.qty), receivedAt: a.receivedAt, damaged: true }, { ...ref, type: 'DAMAGE_IN' });
  } else {
    const taken = await take(input.type === 'WRITE_OFF', input.type === 'OUT' ? 'ADJUSTMENT_OUT' : 'WRITE_OFF');
    await journal(input.type === 'OUT' ? 'Stock shortage' : 'Write-off', ACC.STOCK_LOSS, ACC.INVENTORY, layerValue(taken));
  }
  return { number: refNo };
}

inventory.post('/inventory/adjustments', can('inventory.adjust'), async (req, res) => {
  const body = parse(adjustSchema, req.body);
  res.status(201).json(await tx((t) => adjustStock(t, req.user, body)));
});

// ---- transfers ----
/** A transfer is visible to users of either end. */
const transferScope = (user: AuthUser) => (user.allWarehouses ? {} : { OR: [{ fromId: { in: user.warehouseIds } }, { toId: { in: user.warehouseIds } }] });

inventory.get('/transfers', can('transfer.view'), async (req, res) => {
  const q = parse(listQuery, req.query);
  if (q.warehouseId) assertWarehouse(req.user, q.warehouseId);
  const where: any = { AND: [transferScope(req.user), q.warehouseId ? { OR: [{ fromId: q.warehouseId }, { toId: q.warehouseId }] } : {}], date: dateRange(q) };
  if (q.status) where.status = q.status;
  if (q.q) where.number = like(q.q);
  const page = await paginate(db.stockTransfer as any, { where, orderBy: { id: 'desc' } }, q);
  res.json({ ...page, rows: await decorate(page.rows as any[]) });
});
inventory.get('/transfers/:id', can('transfer.view'), async (req, res) => {
  const tr = await db.stockTransfer.findFirst({ where: { id: idParam(req), ...transferScope(req.user) }, include: { lines: true } });
  if (!tr) throw notFound('Transfer');
  res.json({ ...(await decorateOne(tr)), lines: await decorate(tr.lines) });
});
inventory.post('/transfers', can('transfer.create'), async (req, res) => {
  const body = parse(z.object({ fromId: z.number().int(), toId: z.number().int(), date: zDate.optional(), notes: z.string().max(500).optional(), lines: z.array(z.object({ productId: z.number().int(), unit: z.string(), qty: z.coerce.number().positive() })).min(1) }), req.body);
  res.status(201).json(await tx((t) => createTransfer(t, req.user, { ...body, date: docDate(body.date) })));
});
inventory.post('/transfers/:id/approve', can('transfer.approve'), async (req, res) => { res.json(await tx((t) => decideTransfer(t, req.user, idParam(req), 'approve'))); });
inventory.post('/transfers/:id/reject', can('transfer.approve'), async (req, res) => { res.json(await tx((t) => decideTransfer(t, req.user, idParam(req), 'reject'))); });
inventory.post('/transfers/:id/cancel', can('transfer.create'), async (req, res) => { res.json(await tx((t) => decideTransfer(t, req.user, idParam(req), 'cancel'))); });
inventory.post('/transfers/:id/dispatch', can('transfer.approve'), async (req, res) => {
  const { vehicleNo } = parse(z.object({ vehicleNo: z.string().trim().max(20).optional() }), req.body ?? {});
  res.json(await tx((t) => dispatchTransfer(t, req.user, idParam(req), vehicleNo)));
});
inventory.post('/transfers/:id/receive', can('transfer.receive'), async (req, res) => {
  const { lines } = parse(z.object({ lines: z.array(z.object({ lineId: z.number().int(), qty: z.coerce.number().min(0) })).optional() }), req.body ?? {});
  res.json(await tx((t) => receiveTransfer(t, req.user, idParam(req), lines)));
});
