// The only module that changes stock. Every change writes a StockMovement in the same transaction.
import type { MovementType } from '@prisma/client';
import type { Tx } from '../db.js';
import { bad } from '../lib/errors.js';
import { D, Dec, r2, r3 } from '../lib/money.js';
import { today } from '../lib/common.js';

export interface Ref { type: MovementType; refType: string; refId?: number; refNo?: string; note?: string; userId: number; date: Date }

async function move(t: Tx, batch: { id: number; productId: number; warehouseId: number; unitCost: Dec }, qty: Dec, ref: Ref) {
  await t.stockMovement.create({
    data: { productId: batch.productId, warehouseId: batch.warehouseId, batchId: batch.id, qty, unitCost: batch.unitCost, ...ref },
  });
}

/** Creates a new cost layer. Quantity is in the product base unit. */
export async function addStock(t: Tx, s: {
  productId: number; warehouseId: number; batchNo: string; expiryDate?: Date | null;
  unitCost: Dec; qty: Dec; receivedAt?: Date; damaged?: boolean;
}, ref: Ref) {
  if (s.qty.lte(0)) throw bad('Quantity must be greater than zero.');
  const batch = await t.stockBatch.create({ data: { ...s, receivedAt: s.receivedAt ?? ref.date } });
  await move(t, batch, s.qty, ref);
  return batch;
}

/** Puts quantity back into the layer it came from. */
export async function restoreToBatch(t: Tx, batchId: number, qty: Dec, ref: Ref) {
  const batch = await t.stockBatch.update({ where: { id: batchId }, data: { qty: { increment: qty } } });
  await move(t, batch, qty, ref);
  return batch;
}

export async function takeFromBatch(t: Tx, batchId: number, qty: Dec, ref: Ref) {
  const batch = await t.stockBatch.findUniqueOrThrow({ where: { id: batchId }, include: { product: true } });
  if (qty.lte(0)) throw bad('Quantity must be greater than zero.');
  if (batch.qty.lt(qty)) throw bad(`Only ${batch.qty} ${batch.product.baseUnit} of ${batch.product.name} is left in batch ${batch.batchNo}.`);
  await t.stockBatch.update({ where: { id: batchId }, data: { qty: { decrement: qty } } });
  await move(t, batch, qty.neg(), ref);
  return { batchId, qty, unitCost: batch.unitCost, batchNo: batch.batchNo, expiryDate: batch.expiryDate, receivedAt: batch.receivedAt };
}

/**
 * Issues stock oldest layer first (FIFO), or earliest expiry first (FEFO) for expiry-tracked
 * products. Expired layers are never issued.
 */
export async function issueStock(t: Tx, s: { productId: number; warehouseId: number; qty: Dec; damaged?: boolean }, ref: Ref) {
  const product = await t.product.findUniqueOrThrow({ where: { id: s.productId } });
  const batches = await t.stockBatch.findMany({
    where: {
      productId: s.productId, warehouseId: s.warehouseId, damaged: s.damaged ?? false, qty: { gt: 0 },
      ...(product.trackExpiry && !s.damaged ? { OR: [{ expiryDate: null }, { expiryDate: { gte: today() } }] } : {}),
    },
    orderBy: product.trackExpiry
      ? [{ expiryDate: { sort: 'asc', nulls: 'last' } }, { receivedAt: 'asc' }, { id: 'asc' }]
      : [{ receivedAt: 'asc' }, { id: 'asc' }],
  });
  const available = batches.reduce((a, b) => a.plus(b.qty), D(0));
  if (available.lt(s.qty)) {
    const wh = await t.warehouse.findUniqueOrThrow({ where: { id: s.warehouseId } });
    throw bad(`Insufficient stock of ${product.name} in ${wh.name}: ${available} ${product.baseUnit} available, ${s.qty} needed.`);
  }
  let left = s.qty;
  const taken = [];
  for (const b of batches) {
    if (left.lte(0)) break;
    const q = b.qty.lt(left) ? b.qty : left;
    taken.push(await takeFromBatch(t, b.id, q, ref));
    left = left.minus(q);
  }
  return taken;
}

export const layerValue = (layers: { qty: Dec; unitCost: Dec }[]) => r2(layers.reduce((a, l) => a.plus(r2(l.qty.times(l.unitCost))), D(0)));

/** Converts a quantity entered in some unit to the product base unit. */
export async function resolveUnit(t: Tx, productId: number, unit: string, qty: Dec) {
  const product = await t.product.findUnique({ where: { id: productId }, include: { units: true } });
  if (!product) throw bad('Product not found.');
  const factor = unit === product.baseUnit ? D(1) : product.units.find((u) => u.unit === unit)?.factor;
  if (!factor) throw bad(`${product.name} is not sold or bought in ${unit}.`);
  if (qty.lte(0)) throw bad(`Quantity of ${product.name} must be greater than zero.`);
  return { product, factor, baseQty: r3(qty.times(factor)) };
}
