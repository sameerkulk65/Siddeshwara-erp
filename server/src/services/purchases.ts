import type { Tx } from '../db.js';
import { bad, conflict, notFound } from '../lib/errors.js';
import { D, Dec, min, r2, r3, r6, sum } from '../lib/money.js';
import { addDays, nextNumber } from '../lib/common.js';
import { computeLine } from '../lib/gst.js';
import { assertWarehouse, type AuthUser } from '../lib/auth.js';
import { ACC, post } from './accounting.js';
import { addStock, layerValue, resolveUnit, takeFromBatch } from './inventory.js';
import { releaseAllocations } from './payments.js';

/** A purchase is inter-state when the supplier and the receiving warehouse are in different states. */
async function isInterState(t: Tx, supplierId: number, warehouseId: number) {
  const s = await t.supplier.findUniqueOrThrow({ where: { id: supplierId } });
  const w = await t.warehouse.findUniqueOrThrow({ where: { id: warehouseId } });
  return s.stateCode !== w.stateCode;
}

export interface PoInput {
  supplierId: number; warehouseId: number; date: Date; expectedDate?: Date; notes?: string;
  lines: { productId: number; unit: string; qty: number; rate: number; gstRate?: number }[];
}

export async function createPurchaseOrder(t: Tx, user: AuthUser, input: PoInput) {
  assertWarehouse(user, input.warehouseId);
  const supplier = await t.supplier.findUnique({ where: { id: input.supplierId } });
  const warehouse = await t.warehouse.findUnique({ where: { id: input.warehouseId } });
  if (!supplier?.active) throw bad('Select an active supplier.');
  if (!warehouse?.active) throw bad('Select an active warehouse.');
  const interState = await isInterState(t, supplier.id, warehouse.id);
  const lines = [], totals = [];
  for (const l of input.lines) {
    const { product, factor } = await resolveUnit(t, l.productId, l.unit, D(l.qty));
    const gstRate = D(l.gstRate ?? product.gstRate);
    const c = computeLine({ qty: l.qty, rate: l.rate, gstRate, inclusive: false, interState });
    totals.push(c);
    lines.push({ productId: l.productId, unit: l.unit, factor, qty: D(l.qty), rate: D(l.rate), gstRate });
  }
  const taxable = sum(totals.map((c) => c.taxable)), total = sum(totals.map((c) => c.total));
  return t.purchaseOrder.create({
    data: {
      number: await nextNumber(t, 'PO', input.date), supplierId: supplier.id, warehouseId: warehouse.id, date: input.date,
      expectedDate: input.expectedDate, notes: input.notes, taxable, tax: total.minus(taxable), total,
      createdById: user.id, lines: { create: lines },
    },
  });
}

export async function setPoStatus(t: Tx, user: AuthUser, id: number, action: 'approve' | 'cancel') {
  const po = await t.purchaseOrder.findUnique({ where: { id }, include: { grns: true } });
  if (!po) throw notFound('Purchase order');
  assertWarehouse(user, po.warehouseId);
  if (action === 'approve') {
    if (po.status !== 'DRAFT') throw conflict('Only a draft order can be approved.');
    return t.purchaseOrder.update({ where: { id }, data: { status: 'APPROVED' } });
  }
  if (!['DRAFT', 'APPROVED', 'PARTIALLY_RECEIVED'].includes(po.status)) throw conflict('This order can no longer be cancelled.');
  // Cancelling a part-received order closes the balance; goods already received stay.
  return t.purchaseOrder.update({ where: { id }, data: { status: 'CANCELLED' } });
}

export interface GrnInput {
  poId: number; date: Date; supplierChallanNo?: string; notes?: string;
  lines: { poLineId: number; receivedQty: number; rejectedQty: number; rejectReason?: string; batchNo?: string; expiryDate?: Date }[];
}

export async function receiveGoods(t: Tx, user: AuthUser, input: GrnInput) {
  const po = await t.purchaseOrder.findUnique({ where: { id: input.poId }, include: { lines: true } });
  if (!po) throw notFound('Purchase order');
  assertWarehouse(user, po.warehouseId);
  if (!['APPROVED', 'PARTIALLY_RECEIVED'].includes(po.status)) throw conflict('Goods can only be received against an approved order.');
  if (input.date < po.date) throw bad('The receipt date is before the order date.');

  const number = await nextNumber(t, 'GRN', input.date);
  const grn = await t.grn.create({
    data: { number, poId: po.id, supplierId: po.supplierId, warehouseId: po.warehouseId, date: input.date, supplierChallanNo: input.supplierChallanNo, notes: input.notes, value: 0, createdById: user.id },
  });
  const layers: { qty: Dec; unitCost: Dec }[] = [];
  const seen = new Set<number>();
  let any = false;
  for (const l of input.lines) {
    if (l.receivedQty === 0) continue;
    const pl = po.lines.find((x) => x.id === l.poLineId);
    if (!pl || seen.has(l.poLineId)) throw bad('Invalid purchase order line.');
    seen.add(l.poLineId);
    const product = await t.product.findUniqueOrThrow({ where: { id: pl.productId } });
    const received = D(l.receivedQty), rejected = D(l.rejectedQty), accepted = received.minus(rejected);
    if (accepted.lt(0)) throw bad(`${product.name}: rejected quantity exceeds received quantity.`);
    if (rejected.gt(0) && !l.rejectReason) throw bad(`${product.name}: give a reason for the rejection.`);
    const pending = pl.qty.minus(pl.receivedQty);
    if (accepted.gt(pending)) throw bad(`${product.name}: only ${pending} ${pl.unit} is pending on this order.`);
    if (product.trackBatch && !l.batchNo) throw bad(`${product.name}: batch number is required.`);
    if (product.trackExpiry && !l.expiryDate) throw bad(`${product.name}: expiry date is required.`);
    if (l.expiryDate && l.expiryDate < input.date && accepted.gt(0)) throw bad(`${product.name}: expired goods must be rejected.`);
    const batchNo = l.batchNo || number;
    let batchId: number | null = null;
    if (accepted.gt(0)) {
      const unitCost = r6(pl.rate.div(pl.factor)), qty = r3(accepted.times(pl.factor));
      const batch = await addStock(t, { productId: pl.productId, warehouseId: po.warehouseId, batchNo, expiryDate: l.expiryDate, unitCost, qty },
        { type: 'PURCHASE_RECEIPT', refType: 'GRN', refId: grn.id, refNo: number, userId: user.id, date: input.date });
      batchId = batch.id;
      layers.push({ qty, unitCost });
      await t.purchaseOrderLine.update({ where: { id: pl.id }, data: { receivedQty: { increment: accepted } } });
    }
    await t.grnLine.create({
      data: { grnId: grn.id, poLineId: pl.id, productId: pl.productId, unit: pl.unit, factor: pl.factor, receivedQty: received, acceptedQty: accepted, rejectedQty: rejected, rejectReason: l.rejectReason, rate: pl.rate, gstRate: pl.gstRate, batchNo, expiryDate: l.expiryDate, batchId },
    });
    any = true;
  }
  if (!any) throw bad('Enter the quantity received for at least one product.');

  const value = layerValue(layers);
  await post(t, { date: input.date, narration: `Goods received ${number} against ${po.number}`, refType: 'GRN', refId: grn.id, warehouseId: po.warehouseId, userId: user.id,
    lines: [{ code: ACC.INVENTORY, debit: value }, { code: ACC.GRNI, credit: value }] });

  const lines = await t.purchaseOrderLine.findMany({ where: { poId: po.id } });
  const done = lines.every((x) => x.receivedQty.gte(x.qty));
  await t.purchaseOrder.update({ where: { id: po.id }, data: { status: done ? 'RECEIVED' : 'PARTIALLY_RECEIVED' } });
  return t.grn.update({ where: { id: grn.id }, data: { value } });
}

export interface PurchaseInvoiceInput { grnId: number; supplierInvoiceNo: string; date: Date; dueDate?: Date; taxable?: number; tax?: number }

export async function createPurchaseInvoice(t: Tx, user: AuthUser, input: PurchaseInvoiceInput) {
  const grn = await t.grn.findUnique({ where: { id: input.grnId }, include: { lines: true, invoice: true } });
  if (!grn) throw notFound('GRN');
  assertWarehouse(user, grn.warehouseId);
  if (grn.invoice) throw conflict('A supplier invoice is already recorded for this GRN.');
  const supplier = await t.supplier.findUniqueOrThrow({ where: { id: grn.supplierId } });
  if (await t.purchaseInvoice.findFirst({ where: { supplierId: supplier.id, supplierInvoiceNo: input.supplierInvoiceNo } }))
    throw conflict(`Invoice ${input.supplierInvoiceNo} from ${supplier.name} is already recorded.`);
  const interState = await isInterState(t, supplier.id, grn.warehouseId);
  const computed = grn.lines.map((l) => computeLine({ qty: l.acceptedQty, rate: l.rate, gstRate: l.gstRate, inclusive: false, interState }));
  const taxable = input.taxable !== undefined ? r2(input.taxable) : sum(computed.map((c) => c.taxable));
  const tax = input.tax !== undefined ? r2(input.tax) : sum(computed.map((c) => c.cgst.plus(c.sgst).plus(c.igst)));
  if (taxable.plus(tax).lte(0)) throw bad('The invoice value must be greater than zero.');
  const igst = interState ? tax : D(0);
  const cgst = interState ? D(0) : r2(tax.div(2));
  const sgst = interState ? D(0) : tax.minus(cgst);
  const total = taxable.plus(tax);
  const invoice = await t.purchaseInvoice.create({
    data: {
      number: await nextNumber(t, 'PINV', input.date), supplierInvoiceNo: input.supplierInvoiceNo, grnId: grn.id,
      supplierId: supplier.id, warehouseId: grn.warehouseId, date: input.date,
      dueDate: input.dueDate ?? addDays(input.date, supplier.paymentTermDays), taxable, cgst, sgst, igst, total,
    },
  });
  await post(t, { date: input.date, narration: `Supplier invoice ${input.supplierInvoiceNo} (${invoice.number}) from ${supplier.name}`, refType: 'PURCHASE_INVOICE', refId: invoice.id, warehouseId: grn.warehouseId, userId: user.id,
    lines: [
      { code: ACC.GRNI, debit: grn.value },
      { code: ACC.PRICE_VARIANCE, debit: taxable.minus(grn.value) },
      { code: ACC.IN_CGST, debit: cgst }, { code: ACC.IN_SGST, debit: sgst }, { code: ACC.IN_IGST, debit: igst },
      { code: ACC.AP, credit: total, supplierId: supplier.id },
    ] });
  return invoice;
}

export interface PurchaseReturnInput { invoiceId: number; date: Date; reason: string; lines: { grnLineId: number; qty: number }[] }

export async function createPurchaseReturn(t: Tx, user: AuthUser, input: PurchaseReturnInput) {
  const inv = await t.purchaseInvoice.findUnique({ where: { id: input.invoiceId }, include: { grn: { include: { lines: true } } } });
  if (!inv) throw notFound('Purchase invoice');
  assertWarehouse(user, inv.warehouseId);
  const interState = inv.igst.gt(0);
  // If the supplier billed a different amount from the receipt value, return at the billed price.
  const billedRatio = inv.grn.value.gt(0) ? inv.taxable.div(inv.grn.value) : D(1);
  const number = await nextNumber(t, 'PR', input.date);
  const ret = await t.purchaseReturn.create({
    data: { number, invoiceId: inv.id, supplierId: inv.supplierId, warehouseId: inv.warehouseId, date: input.date, reason: input.reason, taxable: 0, cgst: 0, sgst: 0, igst: 0, total: 0, createdById: user.id },
  });
  let taxable = D(0), cgst = D(0), sgst = D(0), igst = D(0), stockValue = D(0);
  for (const l of input.lines) {
    if (l.qty === 0) continue;
    const gl = await t.grnLine.findUnique({ where: { id: l.grnLineId } });
    if (!gl || gl.grnId !== inv.grnId || !gl.batchId) throw bad('Invalid return line.');
    const qty = D(l.qty), returnable = gl.acceptedQty.minus(gl.returnedQty);
    if (qty.gt(returnable)) throw bad(`Only ${returnable} ${gl.unit} can still be returned.`);
    const taken = await takeFromBatch(t, gl.batchId, r3(qty.times(gl.factor)),
      { type: 'PURCHASE_RETURN', refType: 'PURCHASE_RETURN', refId: ret.id, refNo: number, userId: user.id, date: input.date, note: input.reason });
    const c = computeLine({ qty, rate: r6(gl.rate.times(billedRatio)), gstRate: gl.gstRate, inclusive: false, interState });
    taxable = taxable.plus(c.taxable); cgst = cgst.plus(c.cgst); sgst = sgst.plus(c.sgst); igst = igst.plus(c.igst);
    stockValue = stockValue.plus(layerValue([taken]));
    await t.grnLine.update({ where: { id: gl.id }, data: { returnedQty: { increment: qty } } });
    await t.purchaseReturnLine.create({ data: { returnId: ret.id, grnLineId: gl.id, productId: gl.productId, unit: gl.unit, qty, rate: gl.rate, gstRate: gl.gstRate, taxable: c.taxable, total: c.total } });
  }
  if (taxable.lte(0)) throw bad('Enter the quantity to return.');
  let total = taxable.plus(cgst).plus(sgst).plus(igst);
  const creditLeft = inv.total.minus(inv.returned);
  // Paise differences from line rounding must not push the credit above the invoice.
  if (total.gt(creditLeft)) {
    if (total.minus(creditLeft).gt(1)) throw bad('The return is worth more than the remaining invoice value.');
    taxable = taxable.minus(total.minus(creditLeft)); total = creditLeft;
  }
  await post(t, { date: input.date, narration: `Purchase return ${number} against ${inv.number}`, refType: 'PURCHASE_RETURN', refId: ret.id, warehouseId: inv.warehouseId, userId: user.id,
    lines: [
      { code: ACC.AP, debit: total, supplierId: inv.supplierId },
      { code: ACC.INVENTORY, credit: stockValue },
      { code: ACC.PRICE_VARIANCE, credit: taxable.minus(stockValue) },
      { code: ACC.IN_CGST, credit: cgst }, { code: ACC.IN_SGST, credit: sgst }, { code: ACC.IN_IGST, credit: igst },
    ] });
  // Anything already paid on the returned goods becomes an advance with the supplier.
  const excess = total.minus(inv.total.minus(inv.paid).minus(inv.returned));
  if (excess.gt(0)) await releaseAllocations(t, user, { purchaseInvoiceId: inv.id }, min(excess, inv.paid), input.date);
  await t.purchaseInvoice.update({ where: { id: inv.id }, data: { returned: { increment: total } } });
  return t.purchaseReturn.update({ where: { id: ret.id }, data: { taxable, cgst, sgst, igst, total } });
}

