import type { DeliveryStatus } from '@prisma/client';
import type { Tx } from '../db.js';
import { assertWarehouse, type AuthUser } from '../lib/auth.js';
import { bad, conflict, forbidden, notFound } from '../lib/errors.js';
import { D, Dec } from '../lib/money.js';
import { nextNumber } from '../lib/common.js';
import { vehicleNumber } from '../lib/vehicle.js';

const OPEN: DeliveryStatus[] = ['PENDING', 'PICKING', 'PACKED', 'ASSIGNED', 'DISPATCHED'];

/** Quantity of each invoice line that is not yet delivered, returned or on an open challan. */
export async function deliverable(t: Tx, invoiceId: number) {
  const inv = await t.salesInvoice.findUnique({ where: { id: invoiceId }, include: { lines: true, deliveries: { include: { lines: true } } } });
  if (!inv || inv.docType !== 'INVOICE') throw notFound('Invoice');
  const open = inv.deliveries.filter((d) => OPEN.includes(d.status)).flatMap((d) => d.lines);
  return {
    invoice: inv,
    lines: inv.lines.map((l) => {
      const onChallan = open.filter((o) => o.salesLineId === l.id).reduce<Dec>((a, o) => a.plus(o.qty), D(0));
      const pending = l.qty.minus(l.deliveredQty).minus(l.returnedQty).minus(onChallan);
      return { salesLineId: l.id, description: l.description, unit: l.unit, qty: l.qty, delivered: l.deliveredQty, pending: pending.gt(0) ? pending : D(0) };
    }),
  };
}

export async function createDelivery(t: Tx, user: AuthUser, input: { invoiceId: number; date: Date; notes?: string; lines: { salesLineId: number; qty: number }[] }) {
  const { invoice, lines } = await deliverable(t, input.invoiceId);
  assertWarehouse(user, invoice.warehouseId);
  const chosen = input.lines.filter((l) => l.qty > 0);
  if (!chosen.length) throw bad('Enter at least one quantity to deliver.');
  for (const c of chosen) {
    const l = lines.find((x) => x.salesLineId === c.salesLineId);
    if (!l) throw bad('Invalid invoice line.');
    if (D(c.qty).gt(l.pending)) throw bad(`${l.description}: only ${l.pending} ${l.unit} is pending delivery.`);
  }
  return t.delivery.create({
    data: { number: await nextNumber(t, 'DC', input.date), invoiceId: invoice.id, warehouseId: invoice.warehouseId, date: input.date, notes: input.notes, lines: { create: chosen } },
  });
}

const NEXT: Partial<Record<DeliveryStatus, DeliveryStatus>> = { PENDING: 'PICKING', PICKING: 'PACKED', PACKED: 'ASSIGNED', ASSIGNED: 'DISPATCHED' };

export async function advanceDelivery(t: Tx, user: AuthUser, id: number, input: {
  action: 'next' | 'cancel' | 'deliver'; assigneeId?: number; vehicleNo?: string; driverName?: string;
  delivered?: { lineId: number; qty: number }[];
}) {
  const d = await t.delivery.findUnique({ where: { id }, include: { lines: true } });
  if (!d) throw notFound('Delivery challan');
  const manager = user.permissions.has('delivery.manage');
  // Managers are limited by warehouse; delivery staff by what is assigned to them.
  if (manager) assertWarehouse(user, d.warehouseId);
  if (!manager && (d.assigneeId !== user.id || !['next', 'deliver'].includes(input.action))) throw forbidden('This delivery is not assigned to you.');

  if (input.action === 'cancel') {
    if (!OPEN.includes(d.status) || d.status === 'DISPATCHED') throw conflict('Only an undispatched challan can be cancelled.');
    return t.delivery.update({ where: { id }, data: { status: 'CANCELLED' } });
  }
  if (input.action === 'next') {
    const next = NEXT[d.status];
    if (!next) throw conflict('This challan cannot move further.');
    if (!manager && next !== 'DISPATCHED') throw forbidden();
    if (next === 'ASSIGNED') {
      const assignee = input.assigneeId ? await t.user.findUnique({ where: { id: input.assigneeId } }) : null;
      if (!assignee?.active) throw bad('Select a delivery person.');
      if (!input.vehicleNo) throw bad('Enter the vehicle number.');
      // A registered vehicle supplies its usual driver; hired vehicles can still be typed in.
      const own = await t.vehicle.findUnique({ where: { number: vehicleNumber(input.vehicleNo) } });
      return t.delivery.update({ where: { id }, data: { status: next, assigneeId: assignee.id, vehicleNo: own?.number ?? input.vehicleNo, driverName: input.driverName || own?.driverName } });
    }
    return t.delivery.update({ where: { id }, data: { status: next, ...(next === 'DISPATCHED' ? { dispatchedAt: new Date() } : {}) } });
  }
  if (d.status !== 'DISPATCHED') throw conflict('Only a dispatched challan can be marked delivered.');
  let full = true, any = false;
  for (const l of d.lines) {
    const e = input.delivered?.find((x) => x.lineId === l.id);
    const qty = e ? D(e.qty) : l.qty;
    if (qty.lt(0) || qty.gt(l.qty)) throw bad('Delivered quantity cannot exceed the dispatched quantity.');
    if (qty.lt(l.qty)) full = false;
    if (qty.gt(0)) any = true;
    await t.deliveryLine.update({ where: { id: l.id }, data: { deliveredQty: qty } });
    await t.salesLine.update({ where: { id: l.salesLineId }, data: { deliveredQty: { increment: qty } } });
  }
  if (!any) throw bad('Nothing was marked as delivered.');
  return t.delivery.update({ where: { id }, data: { status: full ? 'DELIVERED' : 'PARTIALLY_DELIVERED', deliveredAt: new Date() } });
}
