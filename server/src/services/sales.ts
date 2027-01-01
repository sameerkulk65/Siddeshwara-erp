import type { PayMethod, PaymentType, Restock } from '@prisma/client';
import type { Tx } from '../db.js';
import { assertWarehouse, type AuthUser } from '../lib/auth.js';
import { bad, notFound } from '../lib/errors.js';
import { D, Dec, min, r2, r3, r6, sum } from '../lib/money.js';
import { addDays, getSettings, nextNumber } from '../lib/common.js';
import { computeLine } from '../lib/gst.js';
import { ACC, post } from './accounting.js';
import { addStock, issueStock, layerValue, resolveUnit, restoreToBatch } from './inventory.js';
import { createPayment, releaseAllocations } from './payments.js';

export async function retailerExposure(t: Tx, retailerId: number) {
  const inv = await t.salesInvoice.aggregate({ where: { retailerId }, _sum: { total: true, paid: true, credited: true } });
  const adv = await t.payment.aggregate({ where: { retailerId, reversedAt: null }, _sum: { unallocated: true } });
  return D(inv._sum.total ?? 0).minus(inv._sum.paid ?? 0).minus(inv._sum.credited ?? 0).minus(adv._sum.unallocated ?? 0);
}

export interface SaleInput {
  retailerId: number; warehouseId: number; date: Date; paymentType: PaymentType; priceInclusive?: boolean;
  lines: { productId: number; unit: string; qty: number; rate?: number; discountPct?: number }[];
  payment?: { method: PayMethod; reference?: string }; overrideCredit?: boolean; notes?: string; vehicleNo?: string;
}

/** Prices and taxes an invoice without saving it. The billing screen and the save path share this. */
export async function priceSale(t: Tx, input: Pick<SaleInput, 'retailerId' | 'warehouseId' | 'priceInclusive' | 'lines'>) {
  const settings = await getSettings(t);
  const retailer = await t.retailer.findUnique({ where: { id: input.retailerId } });
  const warehouse = await t.warehouse.findUnique({ where: { id: input.warehouseId } });
  if (!retailer?.active) throw bad('Select an active retailer.');
  if (!warehouse?.active) throw bad('Select an active warehouse.');
  const interState = retailer.stateCode !== warehouse.stateCode;
  const inclusive = input.priceInclusive ?? settings.invoice.priceInclusive;
  const lines = [];
  for (const l of input.lines) {
    const { product, factor, baseQty } = await resolveUnit(t, l.productId, l.unit, D(l.qty));
    if (!product.active) throw bad(`${product.name} is inactive.`);
    let rate: Dec;
    if (l.rate !== undefined) rate = D(l.rate);
    else {
      const special = await t.retailerPrice.findUnique({ where: { retailerId_productId: { retailerId: retailer.id, productId: product.id } } });
      // Stored selling prices are exclusive of GST.
      const base = (special?.price ?? product.sellingPrice).times(factor);
      rate = D((inclusive ? base.times(product.gstRate.plus(100)).div(100) : base).toFixed(4));
    }
    const c = computeLine({ qty: l.qty, rate, discountPct: l.discountPct, gstRate: product.gstRate, inclusive, interState });
    lines.push({ productId: product.id, description: product.name, hsn: product.hsn, unit: l.unit, factor, qty: D(l.qty), baseQty, rate, discountPct: D(l.discountPct ?? 0), gstRate: product.gstRate, ...c });
  }
  const taxable = sum(lines.map((l) => l.taxable)), cgst = sum(lines.map((l) => l.cgst)), sgst = sum(lines.map((l) => l.sgst)), igst = sum(lines.map((l) => l.igst));
  const exact = taxable.plus(cgst).plus(sgst).plus(igst);
  const total = settings.invoice.roundOff ? exact.toDecimalPlaces(0, 4 /* half up */) : exact;
  return { retailer, warehouse, interState, inclusive, settings, lines, discount: sum(lines.map((l) => l.discount)), taxable, cgst, sgst, igst, roundOff: total.minus(exact), total };
}

export async function createSale(t: Tx, user: AuthUser, input: SaleInput) {
  assertWarehouse(user, input.warehouseId);
  const p = await priceSale(t, input);
  if (p.total.lte(0)) throw bad('The invoice total must be greater than zero.');
  if (input.paymentType === 'CASH' && !input.payment) throw bad('Select how the cash sale was paid.');
  if (input.paymentType === 'CREDIT') {
    const exposure = (await retailerExposure(t, p.retailer.id)).plus(p.total);
    if (exposure.gt(p.retailer.creditLimit)) {
      if (!(input.overrideCredit && user.permissions.has('sales.override_credit')))
        throw bad(`Credit limit exceeded: outstanding would be ₹${exposure.toFixed(2)} against a limit of ₹${p.retailer.creditLimit.toFixed(2)}.`);
    }
  }
  const number = await nextNumber(t, p.settings.invoice.prefix, input.date);
  const invoice = await t.salesInvoice.create({
    data: {
      number, retailerId: p.retailer.id, warehouseId: p.warehouse.id, date: input.date,
      dueDate: input.paymentType === 'CASH' ? input.date : addDays(input.date, p.retailer.creditDays),
      paymentType: input.paymentType, priceInclusive: p.inclusive, placeOfSupply: p.retailer.stateCode, interState: p.interState,
      discount: p.discount, taxable: p.taxable, cgst: p.cgst, sgst: p.sgst, igst: p.igst, roundOff: p.roundOff, total: p.total,
      notes: input.notes, vehicleNo: input.vehicleNo, createdById: user.id,
    },
  });
  let cogs = D(0);
  for (const { baseQty, discount: _d, ...line } of p.lines) {
    const taken = await issueStock(t, { productId: line.productId, warehouseId: p.warehouse.id, qty: baseQty },
      { type: 'SALE', refType: 'SALE', refId: invoice.id, refNo: number, userId: user.id, date: input.date });
    const lineCogs = layerValue(taken);
    cogs = cogs.plus(lineCogs);
    await t.salesLine.create({
      data: { ...line, invoiceId: invoice.id, cogs: lineCogs, batches: { create: taken.map((a) => ({ batchId: a.batchId, qty: a.qty, unitCost: a.unitCost })) } },
    });
  }
  await post(t, { date: input.date, narration: `Sales invoice ${number} to ${p.retailer.shopName}`, refType: 'SALE', refId: invoice.id, warehouseId: p.warehouse.id, userId: user.id,
    lines: [
      { code: ACC.AR, debit: p.total, retailerId: p.retailer.id },
      { code: ACC.SALES, credit: p.taxable },
      { code: ACC.OUT_CGST, credit: p.cgst }, { code: ACC.OUT_SGST, credit: p.sgst }, { code: ACC.OUT_IGST, credit: p.igst },
      { code: ACC.ROUND_OFF, credit: p.roundOff },
      { code: ACC.COGS, debit: cogs }, { code: ACC.INVENTORY, credit: cogs },
    ] });
  await t.salesInvoice.update({ where: { id: invoice.id }, data: { cogs } });
  if (input.paymentType === 'CASH') {
    await createPayment(t, user, {
      direction: 'IN', partyId: p.retailer.id, date: input.date, method: input.payment!.method, reference: input.payment!.reference,
      amount: p.total.toNumber(), warehouseId: p.warehouse.id, allocations: [{ invoiceId: invoice.id, amount: p.total.toNumber() }],
    });
  }
  return t.salesInvoice.findUniqueOrThrow({ where: { id: invoice.id } });
}

/** An extra charge to a retailer (short billing, freight, penalty). No stock movement. */
export async function createDebitNote(t: Tx, user: AuthUser, input: { invoiceId: number; date: Date; reason: string; amount: number; gstRate: number }) {
  const original = await t.salesInvoice.findUnique({ where: { id: input.invoiceId }, include: { retailer: true, lines: { take: 1 } } });
  if (!original || original.docType !== 'INVOICE') throw notFound('Invoice');
  assertWarehouse(user, original.warehouseId);
  const c = computeLine({ qty: 1, rate: input.amount, gstRate: input.gstRate, inclusive: false, interState: original.interState });
  if (c.total.lte(0)) throw bad('Amount must be greater than zero.');
  const number = await nextNumber(t, 'DN', input.date);
  const note = await t.salesInvoice.create({
    data: {
      number, docType: 'DEBIT_NOTE', originalInvoiceId: original.id, retailerId: original.retailerId, warehouseId: original.warehouseId,
      date: input.date, dueDate: addDays(input.date, original.retailer.creditDays), paymentType: 'CREDIT', placeOfSupply: original.placeOfSupply, interState: original.interState,
      taxable: c.taxable, cgst: c.cgst, sgst: c.sgst, igst: c.igst, total: c.total, notes: input.reason, createdById: user.id,
      lines: { create: [{ description: input.reason, hsn: original.lines[0]?.hsn ?? '', unit: 'NOS', factor: 1, qty: 1, rate: input.amount, gstRate: input.gstRate, taxable: c.taxable, cgst: c.cgst, sgst: c.sgst, igst: c.igst, total: c.total }] },
    },
  });
  await post(t, { date: input.date, narration: `Debit note ${number} against ${original.number}: ${input.reason}`, refType: 'DEBIT_NOTE', refId: note.id, warehouseId: original.warehouseId, userId: user.id,
    lines: [
      { code: ACC.AR, debit: c.total, retailerId: original.retailerId }, { code: ACC.SALES, credit: c.taxable },
      { code: ACC.OUT_CGST, credit: c.cgst }, { code: ACC.OUT_SGST, credit: c.sgst }, { code: ACC.OUT_IGST, credit: c.igst },
    ] });
  return note;
}

export interface CreditNoteInput {
  invoiceId: number; date: Date; reason: string;
  lines?: { salesLineId: number; qty: number; restock: Restock }[];
  /** Value-only credit (rate difference, discount after billing). */
  amount?: number; gstRate?: number;
}

export async function createCreditNote(t: Tx, user: AuthUser, input: CreditNoteInput) {
  const inv = await t.salesInvoice.findUnique({ where: { id: input.invoiceId }, include: { lines: { include: { batches: true } }, creditNotes: { include: { lines: true } } } });
  if (!inv) throw notFound('Invoice');
  assertWarehouse(user, inv.warehouseId);
  if (input.date < inv.date) throw bad('A credit note cannot be dated before its invoice.');
  const number = await nextNumber(t, 'CN', input.date);
  const note = await t.creditNote.create({
    data: { number, invoiceId: inv.id, retailerId: inv.retailerId, warehouseId: inv.warehouseId, date: input.date, reason: input.reason, taxable: 0, cgst: 0, sgst: 0, igst: 0, total: 0, createdById: user.id },
  });
  const done: { taxable: Dec; cgst: Dec; sgst: Dec; igst: Dec; total: Dec }[] = [];
  let cost = D(0);
  const requested = (input.lines ?? []).filter((l) => l.qty > 0);

  if (requested.length) {
    for (const r of requested) {
      const line = inv.lines.find((l) => l.id === r.salesLineId);
      if (!line || !line.productId) throw bad('Invalid return line.');
      const qty = D(r.qty), returnable = line.qty.minus(line.returnedQty);
      if (qty.gt(returnable)) throw bad(`${line.description}: only ${returnable} ${line.unit} can be returned.`);
      if (r.restock === 'NONE') throw bad('Choose whether returned goods are saleable or damaged.');
      const prior = inv.creditNotes.flatMap((c) => c.lines).filter((c) => c.salesLineId === line.id);
      // The final return takes the remainder so that paise never drift.
      const part = (k: 'taxable' | 'cgst' | 'sgst' | 'igst') => (qty.eq(returnable) ? line[k].minus(sum(prior.map((x) => x[k]))) : r2(line[k].times(qty).div(line.qty)));
      const v = { taxable: part('taxable'), cgst: part('cgst'), sgst: part('sgst'), igst: part('igst') };
      const total = v.taxable.plus(v.cgst).plus(v.sgst).plus(v.igst);

      const product = await t.product.findUniqueOrThrow({ where: { id: line.productId } });
      let left = r3(qty.times(line.factor)), lineCost = D(0);
      for (const a of [...line.batches].reverse()) {
        if (left.lte(0)) break;
        const q = min(a.qty.minus(a.returnedQty), left);
        if (q.lte(0)) continue;
        const ref = { type: 'SALES_RETURN' as const, refType: 'CREDIT_NOTE', refId: note.id, refNo: number, userId: user.id, date: input.date, note: input.reason };
        if (r.restock === 'GOOD') await restoreToBatch(t, a.batchId, q, ref);
        else {
          const src = await t.stockBatch.findUniqueOrThrow({ where: { id: a.batchId } });
          await addStock(t, { productId: product.id, warehouseId: inv.warehouseId, batchNo: src.batchNo, expiryDate: src.expiryDate, unitCost: a.unitCost, qty: q, receivedAt: src.receivedAt, damaged: true }, ref);
        }
        await t.salesLineBatch.update({ where: { id: a.id }, data: { returnedQty: { increment: q } } });
        lineCost = lineCost.plus(layerValue([{ qty: q, unitCost: a.unitCost }]));
        left = left.minus(q);
      }
      cost = cost.plus(lineCost);
      await t.salesLine.update({ where: { id: line.id }, data: { returnedQty: { increment: qty } } });
      await t.creditNoteLine.create({ data: { creditNoteId: note.id, salesLineId: line.id, productId: product.id, description: line.description, hsn: line.hsn, unit: line.unit, qty, gstRate: line.gstRate, ...v, total, cost: lineCost, restock: r.restock } });
      done.push({ ...v, total });
    }
  } else if (input.amount && input.amount > 0) {
    const gstRate = D(input.gstRate ?? 0);
    const c = computeLine({ qty: 1, rate: input.amount, gstRate, inclusive: false, interState: inv.interState });
    await t.creditNoteLine.create({ data: { creditNoteId: note.id, description: input.reason, hsn: inv.lines[0]?.hsn ?? '', unit: 'NOS', qty: 1, gstRate, taxable: c.taxable, cgst: c.cgst, sgst: c.sgst, igst: c.igst, total: c.total } });
    done.push(c);
  } else throw bad('Enter the quantities being returned, or a credit amount.');

  const taxable = sum(done.map((d) => d.taxable)), cgst = sum(done.map((d) => d.cgst)), sgst = sum(done.map((d) => d.sgst)), igst = sum(done.map((d) => d.igst));
  const exact = taxable.plus(cgst).plus(sgst).plus(igst);
  const creditLeft = inv.total.minus(inv.credited);
  // Returning everything must credit exactly what was billed, including the round-off.
  let total = (await getSettings(t)).invoice.roundOff ? exact.toDecimalPlaces(0, 4) : exact;
  const fullReturn = requested.length > 0 && inv.lines.every((l) => l.returnedQty.plus(requested.find((r) => r.salesLineId === l.id)?.qty ?? 0).gte(l.qty));
  // Only paise of rounding may be absorbed; anything more would misstate the tax being reversed.
  if (exact.minus(creditLeft).gt(1)) throw bad(`Only ₹${creditLeft} of this invoice can still be credited.`);
  if (fullReturn || total.gt(creditLeft)) total = creditLeft;
  if (total.lte(0)) throw bad('This invoice has already been fully credited.');

  await post(t, { date: input.date, narration: `Credit note ${number} against ${inv.number}: ${input.reason}`, refType: 'CREDIT_NOTE', refId: note.id, warehouseId: inv.warehouseId, userId: user.id,
    lines: [
      { code: ACC.SALES_RETURNS, debit: taxable },
      { code: ACC.OUT_CGST, debit: cgst }, { code: ACC.OUT_SGST, debit: sgst }, { code: ACC.OUT_IGST, debit: igst },
      { code: ACC.ROUND_OFF, debit: total.minus(exact) },
      { code: ACC.AR, credit: total, retailerId: inv.retailerId },
      { code: ACC.INVENTORY, debit: cost }, { code: ACC.COGS, credit: cost },
    ] });

  const excess = total.minus(inv.total.minus(inv.paid).minus(inv.credited));
  let toAdvance = D(0);
  if (excess.gt(0)) toAdvance = await releaseAllocations(t, user, { salesInvoiceId: inv.id }, min(excess, inv.paid), input.date);
  await t.salesInvoice.update({ where: { id: inv.id }, data: { credited: { increment: total } } });
  return t.creditNote.update({ where: { id: note.id }, data: { taxable, cgst, sgst, igst, total, roundOff: total.minus(exact), toAdvance } });
}
