import type { PayMethod } from '@prisma/client';
import type { Tx } from '../db.js';
import { assertWarehouse, type AuthUser } from '../lib/auth.js';
import { bad, conflict, notFound } from '../lib/errors.js';
import { D, Dec, min, r2, sum } from '../lib/money.js';
import { nextNumber, today } from '../lib/common.js';
import { ACC, post } from './accounting.js';

const moneyAccount = (m: PayMethod) => (m === 'CASH' ? ACC.CASH : ACC.BANK);

export interface PaymentInput {
  direction: 'IN' | 'OUT'; partyId: number; date: Date; method: PayMethod; amount: number;
  reference?: string; notes?: string; warehouseId?: number;
  allocations?: { invoiceId: number; amount: number }[]; autoAllocate?: boolean;
}

async function openInvoices(t: Tx, direction: 'IN' | 'OUT', partyId: number) {
  if (direction === 'IN') {
    const rows = await t.salesInvoice.findMany({ where: { retailerId: partyId }, orderBy: [{ dueDate: 'asc' }, { id: 'asc' }] });
    return rows.map((r) => ({ id: r.id, number: r.number, warehouseId: r.warehouseId, balance: r.total.minus(r.paid).minus(r.credited) }));
  }
  const rows = await t.purchaseInvoice.findMany({ where: { supplierId: partyId }, orderBy: [{ dueDate: 'asc' }, { id: 'asc' }] });
  return rows.map((r) => ({ id: r.id, number: r.number, warehouseId: r.warehouseId, balance: r.total.minus(r.paid).minus(r.returned) }));
}

/** Applies money to invoices and returns the total applied. Does not post journals. */
async function applyToInvoices(t: Tx, user: AuthUser, direction: 'IN' | 'OUT', partyId: number, paymentId: number, available: Dec, allocations?: { invoiceId: number; amount: number }[], auto?: boolean) {
  const open = await openInvoices(t, direction, partyId);
  let wanted: { invoiceId: number; amount: Dec }[] = [];
  if (allocations?.length) wanted = allocations.filter((a) => a.amount > 0).map((a) => ({ invoiceId: a.invoiceId, amount: r2(a.amount) }));
  else if (auto) {
    let left = available;
    for (const inv of open) {
      if (left.lte(0)) break;
      if (inv.balance.lte(0) || (!user.allWarehouses && !user.warehouseIds.includes(inv.warehouseId))) continue;
      const amount = min(left, inv.balance);
      wanted.push({ invoiceId: inv.id, amount });
      left = left.minus(amount);
    }
  }
  const total = sum(wanted.map((w) => w.amount));
  if (total.gt(available)) throw bad(`Allocations (₹${total}) exceed the available amount (₹${available}).`);
  for (const w of wanted) {
    const inv = open.find((i) => i.id === w.invoiceId);
    if (!inv) throw bad('The invoice does not belong to this party.');
    assertWarehouse(user, inv.warehouseId);
    if (w.amount.gt(inv.balance)) throw bad(`${inv.number} has only ₹${inv.balance} outstanding.`);
    inv.balance = inv.balance.minus(w.amount);
    const key = direction === 'IN' ? { salesInvoiceId: w.invoiceId } : { purchaseInvoiceId: w.invoiceId };
    await t.paymentAllocation.create({ data: { paymentId, ...key, amount: w.amount } });
    if (direction === 'IN') await t.salesInvoice.update({ where: { id: w.invoiceId }, data: { paid: { increment: w.amount } } });
    else await t.purchaseInvoice.update({ where: { id: w.invoiceId }, data: { paid: { increment: w.amount } } });
  }
  return total;
}

export async function createPayment(t: Tx, user: AuthUser, input: PaymentInput) {
  const amount = r2(input.amount);
  if (amount.lte(0)) throw bad('Amount must be greater than zero.');
  if (input.method !== 'CASH' && !input.reference) throw bad('Enter the transaction or cheque reference.');
  if (input.warehouseId) assertWarehouse(user, input.warehouseId);
  const party = input.direction === 'IN'
    ? await t.retailer.findUnique({ where: { id: input.partyId } })
    : await t.supplier.findUnique({ where: { id: input.partyId } });
  if (!party) throw notFound(input.direction === 'IN' ? 'Retailer' : 'Supplier');
  const name = 'shopName' in party ? party.shopName : party.name;

  const number = await nextNumber(t, input.direction === 'IN' ? 'RCT' : 'PAY', input.date);
  const payment = await t.payment.create({
    data: {
      number, direction: input.direction, retailerId: input.direction === 'IN' ? party.id : null,
      supplierId: input.direction === 'OUT' ? party.id : null, warehouseId: input.warehouseId, date: input.date,
      method: input.method, reference: input.reference, amount, unallocated: amount, notes: input.notes, createdById: user.id,
    },
  });
  const applied = await applyToInvoices(t, user, input.direction, party.id, payment.id, amount, input.allocations, input.autoAllocate);
  const advance = amount.minus(applied);
  const lines = input.direction === 'IN'
    ? [{ code: moneyAccount(input.method), debit: amount }, { code: ACC.AR, credit: applied, retailerId: party.id }, { code: ACC.RETAILER_ADV, credit: advance, retailerId: party.id }]
    : [{ code: ACC.AP, debit: applied, supplierId: party.id }, { code: ACC.SUPPLIER_ADV, debit: advance, supplierId: party.id }, { code: moneyAccount(input.method), credit: amount }];
  await post(t, { date: input.date, narration: `${input.direction === 'IN' ? 'Receipt from' : 'Payment to'} ${name} (${number}, ${input.method})`, refType: 'PAYMENT', refId: payment.id, warehouseId: input.warehouseId, userId: user.id, lines });
  return t.payment.update({ where: { id: payment.id }, data: { unallocated: advance } });
}

async function activePayment(t: Tx, id: number) {
  const p = await t.payment.findUnique({ where: { id }, include: { allocations: true } });
  if (!p) throw notFound('Payment');
  if (p.reversedAt) throw conflict('This payment has been reversed.');
  return p;
}

/** Uses an advance already received or paid against invoices. */
export async function allocateAdvance(t: Tx, user: AuthUser, paymentId: number, allocations?: { invoiceId: number; amount: number }[]) {
  const p = await activePayment(t, paymentId);
  const partyId = (p.retailerId ?? p.supplierId)!;
  const applied = await applyToInvoices(t, user, p.direction, partyId, p.id, p.unallocated, allocations, !allocations?.length);
  if (applied.isZero()) throw bad('There is no open invoice to allocate to.');
  const lines = p.direction === 'IN'
    ? [{ code: ACC.RETAILER_ADV, debit: applied, retailerId: partyId }, { code: ACC.AR, credit: applied, retailerId: partyId }]
    : [{ code: ACC.AP, debit: applied, supplierId: partyId }, { code: ACC.SUPPLIER_ADV, credit: applied, supplierId: partyId }];
  await post(t, { date: today(), narration: `Advance allocated from ${p.number}`, refType: 'PAYMENT', refId: p.id, warehouseId: p.warehouseId, userId: user.id, lines });
  return t.payment.update({ where: { id: p.id }, data: { unallocated: { decrement: applied } } });
}

/** Returns already-settled money on an invoice to advance (used by credit notes and purchase returns). */
export async function releaseAllocations(t: Tx, user: AuthUser, key: { salesInvoiceId?: number; purchaseInvoiceId?: number }, amount: Dec, date: Date) {
  let left = amount;
  const allocations = await t.paymentAllocation.findMany({ where: { ...key, amount: { gt: 0 } }, include: { payment: true }, orderBy: { id: 'desc' } });
  for (const a of allocations) {
    if (left.lte(0)) break;
    const part = min(a.amount, left);
    left = left.minus(part);
    await t.paymentAllocation.update({ where: { id: a.id }, data: { amount: { decrement: part } } });
    await t.payment.update({ where: { id: a.paymentId }, data: { unallocated: { increment: part } } });
    const p = a.payment;
    const lines = p.direction === 'IN'
      ? [{ code: ACC.AR, debit: part, retailerId: p.retailerId! }, { code: ACC.RETAILER_ADV, credit: part, retailerId: p.retailerId! }]
      : [{ code: ACC.SUPPLIER_ADV, debit: part, supplierId: p.supplierId! }, { code: ACC.AP, credit: part, supplierId: p.supplierId! }];
    await post(t, { date, narration: `Settlement released to advance on ${p.number}`, refType: 'PAYMENT', refId: p.id, warehouseId: p.warehouseId, userId: user.id, lines });
  }
  const released = amount.minus(left);
  if (released.gt(0)) {
    if (key.salesInvoiceId) await t.salesInvoice.update({ where: { id: key.salesInvoiceId }, data: { paid: { decrement: released } } });
    else await t.purchaseInvoice.update({ where: { id: key.purchaseInvoiceId! }, data: { paid: { decrement: released } } });
  }
  return released;
}

/** Pays an unused advance back. */
export async function refundAdvance(t: Tx, user: AuthUser, paymentId: number, input: { amount: number; method: PayMethod; date: Date }) {
  const p = await activePayment(t, paymentId);
  const amount = r2(input.amount);
  if (amount.lte(0) || amount.gt(p.unallocated)) throw bad(`Refund must be between ₹0.01 and ₹${p.unallocated}.`);
  const lines = p.direction === 'IN'
    ? [{ code: ACC.RETAILER_ADV, debit: amount, retailerId: p.retailerId! }, { code: moneyAccount(input.method), credit: amount }]
    : [{ code: moneyAccount(input.method), debit: amount }, { code: ACC.SUPPLIER_ADV, credit: amount, supplierId: p.supplierId! }];
  await post(t, { date: input.date, narration: `Advance refunded on ${p.number}`, refType: 'PAYMENT', refId: p.id, warehouseId: p.warehouseId, userId: user.id, lines });
  return t.payment.update({ where: { id: p.id }, data: { unallocated: { decrement: amount } } });
}

/** Reverses a wrong entry or bounced cheque: invoices reopen and all journals are contra-posted. */
export async function reversePayment(t: Tx, user: AuthUser, paymentId: number, reason: string) {
  const p = await activePayment(t, paymentId);
  if (p.warehouseId) assertWarehouse(user, p.warehouseId);
  const allocated = sum(p.allocations.map((a) => a.amount));
  if (!allocated.plus(p.unallocated).eq(p.amount)) throw conflict('Part of this advance was refunded, so it cannot be reversed.');
  for (const a of p.allocations) {
    if (a.amount.isZero()) continue;
    if (a.salesInvoiceId) await t.salesInvoice.update({ where: { id: a.salesInvoiceId }, data: { paid: { decrement: a.amount } } });
    else await t.purchaseInvoice.update({ where: { id: a.purchaseInvoiceId! }, data: { paid: { decrement: a.amount } } });
    await t.paymentAllocation.update({ where: { id: a.id }, data: { amount: D(0) } });
  }
  const entries = await t.journalEntry.findMany({ where: { refType: 'PAYMENT', refId: p.id }, include: { lines: true } });
  await post(t, { date: today(), narration: `Reversal of ${p.number}: ${reason}`, refType: 'PAYMENT_REVERSAL', refId: p.id, warehouseId: p.warehouseId, userId: user.id,
    lines: entries.flatMap((e) => e.lines.map((l) => ({ accountId: l.accountId, debit: l.credit, credit: l.debit, retailerId: l.retailerId ?? undefined, supplierId: l.supplierId ?? undefined }))) });
  return t.payment.update({ where: { id: p.id }, data: { reversedAt: new Date(), unallocated: 0, notes: [p.notes, `Reversed: ${reason}`].filter(Boolean).join(' | ') } });
}
