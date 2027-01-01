import type { Tx } from '../db.js';
import { assertWarehouse, type AuthUser } from '../lib/auth.js';
import { bad, conflict, notFound } from '../lib/errors.js';
import { D, Dec, r3 } from '../lib/money.js';
import { nextNumber, today } from '../lib/common.js';
import { ACC, post } from './accounting.js';
import { addStock, issueStock, layerValue, resolveUnit } from './inventory.js';

export interface TransferInput { fromId: number; toId: number; date: Date; notes?: string; lines: { productId: number; unit: string; qty: number }[] }

export async function createTransfer(t: Tx, user: AuthUser, input: TransferInput) {
  if (input.fromId === input.toId) throw bad('Choose two different warehouses.');
  // The request may be raised from either end.
  if (!user.allWarehouses && !user.warehouseIds.includes(input.toId)) assertWarehouse(user, input.fromId);
  const count = await t.warehouse.count({ where: { id: { in: [input.fromId, input.toId] }, active: true } });
  if (count !== 2) throw bad('Both warehouses must be active.');
  const lines = [];
  for (const l of input.lines) {
    const { factor } = await resolveUnit(t, l.productId, l.unit, D(l.qty));
    lines.push({ productId: l.productId, unit: l.unit, factor, qty: D(l.qty) });
  }
  return t.stockTransfer.create({
    data: { number: await nextNumber(t, 'ST', input.date), fromId: input.fromId, toId: input.toId, date: input.date, notes: input.notes, requestedById: user.id, lines: { create: lines } },
  });
}

async function load(t: Tx, id: number) {
  const tr = await t.stockTransfer.findUnique({ where: { id }, include: { lines: { include: { allocations: true } } } });
  if (!tr) throw notFound('Transfer');
  return tr;
}

export async function decideTransfer(t: Tx, user: AuthUser, id: number, action: 'approve' | 'reject' | 'cancel') {
  const tr = await load(t, id);
  assertWarehouse(user, action === 'cancel' && user.warehouseIds.includes(tr.toId) ? tr.toId : tr.fromId);
  if (action === 'cancel') {
    if (!['REQUESTED', 'APPROVED'].includes(tr.status)) throw conflict('Dispatched transfers cannot be cancelled.');
    return t.stockTransfer.update({ where: { id }, data: { status: 'CANCELLED' } });
  }
  if (tr.status !== 'REQUESTED') throw conflict('This transfer is not awaiting approval.');
  return t.stockTransfer.update({ where: { id }, data: action === 'approve' ? { status: 'APPROVED', approvedById: user.id, approvedAt: new Date() } : { status: 'REJECTED', approvedById: user.id } });
}

export async function dispatchTransfer(t: Tx, user: AuthUser, id: number, vehicleNo?: string) {
  const tr = await load(t, id);
  assertWarehouse(user, tr.fromId);
  if (tr.status !== 'APPROVED') throw conflict('Only an approved transfer can be dispatched.');
  const date = today();
  const layers: { qty: Dec; unitCost: Dec }[] = [];
  for (const line of tr.lines) {
    const taken = await issueStock(t, { productId: line.productId, warehouseId: tr.fromId, qty: r3(line.qty.times(line.factor)) },
      { type: 'TRANSFER_OUT', refType: 'TRANSFER', refId: tr.id, refNo: tr.number, userId: user.id, date });
    for (const a of taken) {
      await t.transferAllocation.create({ data: { lineId: line.id, batchNo: a.batchNo, expiryDate: a.expiryDate, unitCost: a.unitCost, qty: a.qty, receivedAt: a.receivedAt } });
      layers.push(a);
    }
  }
  const value = layerValue(layers);
  await post(t, { date, narration: `Stock dispatched on ${tr.number}`, refType: 'TRANSFER', refId: tr.id, warehouseId: tr.fromId, userId: user.id,
    lines: [{ code: ACC.TRANSIT, debit: value }, { code: ACC.INVENTORY, credit: value }] });
  return t.stockTransfer.update({ where: { id }, data: { status: 'IN_TRANSIT', dispatchedAt: new Date(), vehicleNo } });
}

/** Confirms receipt. Any shortfall against the dispatched quantity is booked as a loss. */
export async function receiveTransfer(t: Tx, user: AuthUser, id: number, received?: { lineId: number; qty: number }[]) {
  const tr = await load(t, id);
  assertWarehouse(user, tr.toId);
  if (tr.status !== 'IN_TRANSIT') throw conflict('This transfer is not in transit.');
  const date = today();
  let dispatched = D(0), arrived = D(0);
  for (const line of tr.lines) {
    const entry = received?.find((r) => r.lineId === line.id);
    const qty = entry ? D(entry.qty) : line.qty;
    if (qty.lt(0) || qty.gt(line.qty)) throw bad('Received quantity cannot exceed the dispatched quantity.');
    let left = r3(qty.times(line.factor));
    for (const a of line.allocations) {
      dispatched = dispatched.plus(layerValue([a]));
      const q = a.qty.lt(left) ? a.qty : left;
      if (q.lte(0)) continue;
      // Batch, expiry, cost and age travel with the goods so FIFO and FEFO stay correct.
      await addStock(t, { productId: line.productId, warehouseId: tr.toId, batchNo: a.batchNo, expiryDate: a.expiryDate, unitCost: a.unitCost, qty: q, receivedAt: a.receivedAt },
        { type: 'TRANSFER_IN', refType: 'TRANSFER', refId: tr.id, refNo: tr.number, userId: user.id, date });
      arrived = arrived.plus(layerValue([{ qty: q, unitCost: a.unitCost }]));
      left = left.minus(q);
    }
    await t.stockTransferLine.update({ where: { id: line.id }, data: { receivedQty: qty } });
  }
  await post(t, { date, narration: `Stock received on ${tr.number}`, refType: 'TRANSFER', refId: tr.id, warehouseId: tr.toId, userId: user.id,
    lines: [{ code: ACC.INVENTORY, debit: arrived }, { code: ACC.STOCK_LOSS, debit: dispatched.minus(arrived) }, { code: ACC.TRANSIT, credit: dispatched }] });
  return t.stockTransfer.update({ where: { id }, data: { status: 'RECEIVED', receivedById: user.id, receivedAt: new Date() } });
}
