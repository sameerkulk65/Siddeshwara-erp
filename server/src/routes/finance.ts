import { Router } from 'express';
import { z } from 'zod';
import { db, tx } from '../db.js';
import { assertCompanyWide, assertWarehouse, can, warehouseFilter } from '../lib/auth.js';
import { dateRange, docDate, idParam, like, listQuery, nextNumber, paginate, parse, today, zDate } from '../lib/common.js';
import { decorate } from '../lib/decorate.js';
import { bad, conflict, notFound } from '../lib/errors.js';
import { D, r2 } from '../lib/money.js';
import { ACC, post } from '../services/accounting.js';
import * as pay from '../services/payments.js';

export const finance = Router();
const num = z.coerce.number().positive();
const text = z.string().trim().max(500);
const method = z.enum(['CASH', 'UPI', 'BANK', 'NEFT', 'RTGS', 'CHEQUE']);
const allocations = z.array(z.object({ invoiceId: z.number().int(), amount: z.coerce.number().min(0) })).optional();
const perm = (direction: string) => (direction === 'IN' ? 'payment.receive' : 'payment.pay');

finance.get('/payments', can('payment.view'), async (req, res) => {
  const q = parse(listQuery, req.query);
  const where: any = { date: dateRange(q), retailerId: q.retailerId, supplierId: q.supplierId };
  // Company-level receipts carry no warehouse, so scoped users see only their warehouses' entries and their own.
  if (q.warehouseId) where.warehouseId = warehouseFilter(req.user, q.warehouseId);
  else if (!req.user.allWarehouses) where.AND = [{ OR: [{ warehouseId: { in: req.user.warehouseIds } }, { createdById: req.user.id }] }];
  if (q.status === 'IN' || q.status === 'OUT') where.direction = q.status;
  if (q.q) where.OR = [{ number: like(q.q) }, { reference: like(q.q) }];
  const page = await paginate(db.payment as any, { where, include: { allocations: true }, orderBy: { id: 'desc' } }, q);
  res.json({ ...page, rows: await decorate(page.rows as any[]) });
});

finance.get('/payments/open-invoices', can('payment.view'), async (req, res) => {
  const q = parse(z.object({ direction: z.enum(['IN', 'OUT']), partyId: z.coerce.number().int() }), req.query);
  const warehouseId = warehouseFilter(req.user);
  const rows = q.direction === 'IN'
    ? (await db.salesInvoice.findMany({ where: { retailerId: q.partyId, warehouseId }, orderBy: { dueDate: 'asc' } })).map((r) => ({ id: r.id, number: r.number, date: r.date, dueDate: r.dueDate, total: r.total, balance: r.total.minus(r.paid).minus(r.credited) }))
    : (await db.purchaseInvoice.findMany({ where: { supplierId: q.partyId, warehouseId }, orderBy: { dueDate: 'asc' } })).map((r) => ({ id: r.id, number: `${r.number} (${r.supplierInvoiceNo})`, date: r.date, dueDate: r.dueDate, total: r.total, balance: r.total.minus(r.paid).minus(r.returned) }));
  res.json(rows.filter((r) => r.balance.gt(0)));
});

finance.post('/payments', can('payment.receive', 'payment.pay'), async (req, res) => {
  const body = parse(z.object({ direction: z.enum(['IN', 'OUT']), partyId: z.number().int(), date: zDate.optional(), method, amount: num, reference: text.optional(), notes: text.optional(), warehouseId: z.number().int().optional(), allocations, autoAllocate: z.boolean().optional() }), req.body);
  if (!req.user.permissions.has(perm(body.direction))) throw bad('You cannot record this kind of payment.');
  res.status(201).json(await tx((t) => pay.createPayment(t, req.user, { ...body, date: docDate(body.date) })));
});

async function paymentFor(req: any) {
  const p = await db.payment.findUnique({ where: { id: idParam(req) } });
  if (!p) throw notFound('Payment');
  if (!req.user.permissions.has(perm(p.direction))) throw bad('You cannot change this kind of payment.');
  if (p.warehouseId) assertWarehouse(req.user, p.warehouseId);
  return p;
}
finance.post('/payments/:id/allocate', can('payment.receive', 'payment.pay'), async (req, res) => {
  const p = await paymentFor(req);
  const body = parse(z.object({ allocations }), req.body ?? {});
  res.json(await tx((t) => pay.allocateAdvance(t, req.user, p.id, body.allocations)));
});
finance.post('/payments/:id/refund', can('payment.receive', 'payment.pay'), async (req, res) => {
  const p = await paymentFor(req);
  const body = parse(z.object({ amount: num, method, date: zDate.optional() }), req.body);
  res.json(await tx((t) => pay.refundAdvance(t, req.user, p.id, { ...body, date: docDate(body.date) })));
});
finance.post('/payments/:id/reverse', can('accounting.manage'), async (req, res) => {
  const p = await paymentFor(req);
  const body = parse(z.object({ reason: text.min(3) }), req.body);
  res.json(await tx((t) => pay.reversePayment(t, req.user, p.id, body.reason)));
});

// ---- reminders ----
finance.get('/reminders', can('payment.view'), async (req, res) => {
  const q = parse(listQuery, req.query);
  const invoices = await db.salesInvoice.findMany({ where: { warehouseId: warehouseFilter(req.user, q.warehouseId), dueDate: { lt: today() }, retailer: q.q ? { shopName: like(q.q) } : undefined }, include: { retailer: true }, orderBy: { dueDate: 'asc' } });
  const map = new Map<number, any>();
  for (const i of invoices) {
    const balance = i.total.minus(i.paid).minus(i.credited);
    if (balance.lte(0)) continue;
    const r = map.get(i.retailerId) ?? { retailerId: i.retailerId, shopName: i.retailer.shopName, ownerName: i.retailer.ownerName, phone: i.retailer.phone, overdue: D(0), oldestDue: i.dueDate, invoices: [] as string[] };
    r.overdue = r.overdue.plus(balance);
    r.invoices.push(i.number);
    map.set(i.retailerId, r);
  }
  const history = await db.paymentReminder.findMany({ where: { retailerId: { in: [...map.keys()] } }, orderBy: { id: 'desc' } });
  const rows = [...map.values()].map((r) => ({
    ...r, lastReminded: history.find((h) => h.retailerId === r.retailerId)?.createdAt ?? null,
    message: `Dear ${r.ownerName}, ₹${r.overdue.toFixed(2)} is overdue from ${r.shopName} on invoice(s) ${r.invoices.join(', ')}. Kindly arrange payment. Thank you.`,
  }));
  res.json({ rows: rows.slice((q.page - 1) * q.pageSize, q.page * q.pageSize), total: rows.length, page: q.page, pageSize: q.pageSize });
});
finance.post('/reminders', can('payment.view'), async (req, res) => {
  const body = parse(z.object({ retailerId: z.number().int(), channel: z.enum(['WHATSAPP', 'SMS', 'PHONE', 'EMAIL']), message: text.min(3) }), req.body);
  res.status(201).json(await db.paymentReminder.create({ data: { ...body, createdById: req.user.id } }));
});

// ---- accounting ----
// Control accounts are maintained by their sub-ledgers and cannot be journalled by hand.
const CONTROL: string[] = [ACC.AR, ACC.AP, ACC.INVENTORY, ACC.TRANSIT, ACC.GRNI, ACC.RETAILER_ADV, ACC.SUPPLIER_ADV];

finance.get('/accounting/accounts', can('accounting.view', 'expense.manage'), async (req, res) => {
  assertCompanyWide(req.user);
  const sums = await db.journalLine.groupBy({ by: ['accountId'], _sum: { debit: true, credit: true } });
  const accounts = await db.account.findMany({ orderBy: { code: 'asc' } });
  res.json(accounts.map((a) => {
    const s = sums.find((x) => x.accountId === a.id);
    const net = D(s?._sum.debit ?? 0).minus(s?._sum.credit ?? 0);
    return { ...a, control: CONTROL.includes(a.code), balance: ['ASSET', 'EXPENSE'].includes(a.type) ? net : net.neg() };
  }));
});
const accountSchema = z.object({ code: z.string().regex(/^\d{4,6}$/), name: text.min(2), type: z.enum(['ASSET', 'LIABILITY', 'EQUITY', 'INCOME', 'EXPENSE']), isCash: z.boolean().default(false), isBank: z.boolean().default(false), active: z.boolean().default(true) });
finance.post('/accounting/accounts', can('accounting.manage'), async (req, res) => { res.status(201).json(await db.account.create({ data: parse(accountSchema, req.body) })); });
finance.put('/accounting/accounts/:id', can('accounting.manage'), async (req, res) => {
  const a = await db.account.findUnique({ where: { id: idParam(req) } });
  if (!a) throw notFound('Account');
  const body = parse(accountSchema, req.body);
  if (a.system) throw conflict('System accounts cannot be edited.');
  res.json(await db.account.update({ where: { id: a.id }, data: body }));
});

finance.get('/accounting/journals', can('accounting.view'), async (req, res) => {
  assertCompanyWide(req.user);
  const q = parse(listQuery, req.query);
  const where: any = { date: dateRange(q), warehouseId: q.warehouseId };
  if (q.q) where.OR = [{ number: like(q.q) }, { narration: like(q.q) }];
  const page = await paginate(db.journalEntry as any, { where, include: { lines: { include: { account: true } } }, orderBy: { id: 'desc' } }, q);
  res.json({ ...page, rows: (await decorate(page.rows as any[])).map((e) => ({ ...e, amount: e.lines.reduce((a: any, l: any) => a.plus(l.debit), D(0)) })) });
});
finance.post('/accounting/journals', can('accounting.manage'), async (req, res) => {
  assertCompanyWide(req.user);
  const body = parse(z.object({ date: zDate.optional(), narration: text.min(3), lines: z.array(z.object({ accountId: z.number().int(), debit: z.coerce.number().min(0).default(0), credit: z.coerce.number().min(0).default(0) })).min(2) }), req.body);
  const accounts = await db.account.findMany({ where: { id: { in: body.lines.map((l) => l.accountId) } } });
  for (const l of body.lines) {
    const a = accounts.find((x) => x.id === l.accountId);
    if (!a?.active) throw bad('Select an active account on every line.');
    if (CONTROL.includes(a.code)) throw bad(`${a.name} is a control account and is posted automatically.`);
    if (l.debit > 0 === l.credit > 0) throw bad('Each line needs either a debit or a credit.');
  }
  res.status(201).json(await tx((t) => post(t, { date: docDate(body.date), narration: body.narration, refType: 'MANUAL', userId: req.user.id, lines: body.lines })));
});

finance.get('/accounting/expenses', can('expense.manage', 'accounting.view'), async (req, res) => {
  const q = parse(listQuery, req.query);
  const where: any = { date: dateRange(q), warehouseId: warehouseFilter(req.user, q.warehouseId) };
  if (q.q) where.OR = [{ number: like(q.q) }, { vendor: like(q.q) }, { notes: like(q.q) }];
  const page = await paginate(db.expense as any, { where, orderBy: { id: 'desc' } }, q);
  const accounts = new Map((await db.account.findMany()).map((a) => [a.id, a.name]));
  res.json({ ...page, rows: (await decorate(page.rows as any[])).map((e) => ({ ...e, accountName: accounts.get(e.accountId), paidFromName: accounts.get(e.paidFromId) })) });
});
finance.post('/accounting/expenses', can('expense.manage'), async (req, res) => {
  const body = parse(z.object({ date: zDate.optional(), accountId: z.number().int(), paidFromId: z.number().int(), amount: num, inputGst: z.coerce.number().min(0).default(0), warehouseId: z.number().int().optional(), vendor: text.optional(), notes: text.optional() }), req.body);
  if (body.warehouseId) assertWarehouse(req.user, body.warehouseId); else assertCompanyWide(req.user);
  if (body.inputGst >= body.amount) throw bad('inputGst: must be less than the total amount');
  const date = docDate(body.date);
  res.status(201).json(await tx(async (t) => {
    const account = await t.account.findUnique({ where: { id: body.accountId } });
    const from = await t.account.findUnique({ where: { id: body.paidFromId } });
    if (account?.type !== 'EXPENSE') throw bad('accountId: select an expense account');
    if (!from?.isCash && !from?.isBank) throw bad('paidFromId: select a cash or bank account');
    const number = await nextNumber(t, 'EXP', date);
    const e = await t.expense.create({ data: { ...body, date, number, createdById: req.user.id } });
    // Intra-state input tax on expenses is split equally between CGST and SGST.
    const cgst = r2(D(body.inputGst).div(2));
    await post(t, { date, narration: `${number} ${account.name}${body.vendor ? ` - ${body.vendor}` : ''}`, refType: 'EXPENSE', refId: e.id, warehouseId: body.warehouseId, userId: req.user.id,
      lines: [{ accountId: account.id, debit: D(body.amount).minus(body.inputGst) }, { code: ACC.IN_CGST, debit: cgst }, { code: ACC.IN_SGST, debit: D(body.inputGst).minus(cgst) }, { accountId: from.id, credit: body.amount }] });
    return e;
  }));
});
