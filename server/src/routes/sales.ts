import { Router } from 'express';
import { z } from 'zod';
import { db, tx } from '../db.js';
import { assertWarehouse, can, warehouseFilter, type AuthUser } from '../lib/auth.js';
import { dateRange, docDate, getSettings, idParam, like, listQuery, paginate, parse, zDate } from '../lib/common.js';
import { decorate, decorateOne } from '../lib/decorate.js';
import { notFound } from '../lib/errors.js';
import { creditNotePdf, invoicePdf } from '../reports/invoicePdf.js';
import { eInvoicePayload, eWayBillPayload } from '../reports/compliance.js';
import { advanceDelivery, createDelivery, deliverable } from '../services/deliveries.js';
import * as svc from '../services/sales.js';

export const sales = Router();
const num = z.coerce.number().min(0);
const text = z.string().trim().max(500);

const saleSchema = z.object({
  retailerId: z.number().int(), warehouseId: z.number().int(), date: zDate.optional(), paymentType: z.enum(['CASH', 'CREDIT']), priceInclusive: z.boolean().optional(),
  lines: z.array(z.object({ productId: z.number().int(), unit: z.string(), qty: z.coerce.number().positive(), rate: num.optional(), discountPct: num.max(100).optional() })).min(1),
  payment: z.object({ method: z.enum(['CASH', 'UPI', 'BANK', 'NEFT', 'RTGS', 'CHEQUE']), reference: text.optional() }).optional(),
  overrideCredit: z.boolean().optional(), notes: text.optional(), vehicleNo: text.optional(),
});

sales.get('/sales', can('sales.view'), async (req, res) => {
  const q = parse(listQuery, req.query);
  const where: any = { warehouseId: warehouseFilter(req.user, q.warehouseId), date: dateRange(q), retailerId: q.retailerId };
  if (q.q) where.OR = [{ number: like(q.q) }, { retailer: { shopName: like(q.q) } }];
  const page = await paginate(db.salesInvoice as any, { where, orderBy: { id: 'desc' } }, q);
  res.json({ ...page, rows: (await decorate(page.rows as any[])).map((r) => ({ ...r, balance: r.total.minus(r.paid).minus(r.credited) })) });
});

async function loadInvoice(user: AuthUser, id: number) {
  const inv = await db.salesInvoice.findUnique({ where: { id }, include: { lines: true, retailer: true, creditNotes: true, deliveries: true, allocations: { where: { amount: { gt: 0 } }, include: { payment: true } } } });
  if (!inv) throw notFound('Invoice');
  assertWarehouse(user, inv.warehouseId);
  const warehouse = await db.warehouse.findUniqueOrThrow({ where: { id: inv.warehouseId } });
  return { ...inv, warehouse, balance: inv.total.minus(inv.paid).minus(inv.credited) };
}

sales.get('/sales/:id', can('sales.view'), async (req, res) => { res.json(await decorateOne(await loadInvoice(req.user, idParam(req)))); });

sales.post('/sales/preview', can('sales.create'), async (req, res) => {
  const body = parse(saleSchema.pick({ retailerId: true, warehouseId: true, priceInclusive: true, lines: true }), req.body);
  assertWarehouse(req.user, body.warehouseId);
  const p = await svc.priceSale(db, body);
  const outstanding = await svc.retailerExposure(db, body.retailerId);
  res.json({ lines: p.lines, interState: p.interState, inclusive: p.inclusive, discount: p.discount, taxable: p.taxable, cgst: p.cgst, sgst: p.sgst, igst: p.igst, roundOff: p.roundOff, total: p.total, outstanding, creditLimit: p.retailer.creditLimit });
});

sales.post('/sales', can('sales.create'), async (req, res) => {
  const body = parse(saleSchema, req.body);
  res.status(201).json(await tx((t) => svc.createSale(t, req.user, { ...body, date: docDate(body.date) })));
});

sales.get('/sales/:id/pdf', can('sales.view'), async (req, res) => {
  const inv = await loadInvoice(req.user, idParam(req));
  invoicePdf(res, inv, await getSettings(), req.query.download === '1');
});
sales.get('/sales/:id/einvoice', can('sales.view'), async (req, res) => { res.json(eInvoicePayload(await loadInvoice(req.user, idParam(req)), await getSettings())); });
sales.get('/sales/:id/ewaybill', can('sales.view'), async (req, res) => { res.json(eWayBillPayload(await loadInvoice(req.user, idParam(req)), await getSettings())); });
sales.patch('/sales/:id/compliance', can('sales.create'), async (req, res) => {
  const inv = await loadInvoice(req.user, idParam(req));
  const body = parse(z.object({ irn: z.string().trim().max(64).nullable(), ackNo: z.string().trim().max(30).nullable(), ewayBillNo: z.string().trim().max(20).nullable(), vehicleNo: z.string().trim().max(20).nullable() }).partial(), req.body);
  res.json(await db.salesInvoice.update({ where: { id: inv.id }, data: body }));
});
sales.post('/sales/:id/debit-note', can('sales.return'), async (req, res) => {
  const body = parse(z.object({ date: zDate.optional(), reason: text.min(3), amount: z.coerce.number().positive(), gstRate: num.max(100) }), req.body);
  res.status(201).json(await tx((t) => svc.createDebitNote(t, req.user, { ...body, invoiceId: idParam(req), date: docDate(body.date) })));
});

sales.get('/credit-notes', can('sales.view'), async (req, res) => {
  const q = parse(listQuery, req.query);
  const where: any = { warehouseId: warehouseFilter(req.user, q.warehouseId), date: dateRange(q), retailerId: q.retailerId };
  if (q.q) where.OR = [{ number: like(q.q) }, { reason: like(q.q) }, { invoice: { number: like(q.q) } }];
  const page = await paginate(db.creditNote as any, { where, include: { invoice: { select: { number: true } } }, orderBy: { id: 'desc' } }, q);
  res.json({ ...page, rows: await decorate(page.rows as any[]) });
});
sales.post('/credit-notes', can('sales.return'), async (req, res) => {
  const body = parse(z.object({
    invoiceId: z.number().int(), date: zDate.optional(), reason: text.min(3), amount: num.optional(), gstRate: num.max(100).optional(),
    lines: z.array(z.object({ salesLineId: z.number().int(), qty: num, restock: z.enum(['GOOD', 'DAMAGED']) })).optional(),
  }), req.body);
  res.status(201).json(await tx((t) => svc.createCreditNote(t, req.user, { ...body, date: docDate(body.date) })));
});
sales.get('/credit-notes/:id/pdf', can('sales.view'), async (req, res) => {
  const note = await db.creditNote.findUnique({ where: { id: idParam(req) }, include: { lines: true, invoice: { include: { retailer: true } } } });
  if (!note) throw notFound('Credit note');
  assertWarehouse(req.user, note.warehouseId);
  creditNotePdf(res, note, await getSettings(), req.query.download === '1');
});

// ---- delivery ----
const deliveryScope = (user: AuthUser) => (user.permissions.has('delivery.manage') || user.permissions.has('sales.view') ? {} : { assigneeId: user.id });
const warehouseScope = (user: AuthUser, id?: number) => {
  // Delivery executives are limited by assignment; everyone else by warehouse.
  if (!id && !user.permissions.has('delivery.manage') && !user.permissions.has('sales.view')) return undefined;
  return warehouseFilter(user, id);
};

sales.get('/deliveries', can('delivery.view'), async (req, res) => {
  const q = parse(listQuery, req.query);
  const where: any = { ...deliveryScope(req.user), warehouseId: warehouseScope(req.user, q.warehouseId), date: dateRange(q) };
  if (q.status === 'pending') where.status = { in: ['PENDING', 'PICKING', 'PACKED', 'ASSIGNED', 'DISPATCHED'] };
  else if (q.status) where.status = q.status;
  if (q.q) where.OR = [{ number: like(q.q) }, { vehicleNo: like(q.q) }, { invoice: { number: like(q.q) } }, { invoice: { retailer: { shopName: like(q.q) } } }];
  const page = await paginate(db.delivery as any, { where, include: { invoice: { include: { retailer: true, lines: true } }, lines: true }, orderBy: { id: 'desc' } }, q);
  res.json({
    ...page,
    rows: (await decorate(page.rows as any[])).map(({ invoice, lines, ...d }) => ({
      ...d, invoiceNumber: invoice.number, retailerName: invoice.retailer.shopName, address: invoice.retailer.address, phone: invoice.retailer.phone,
      lines: lines.map((l: any) => { const s = invoice.lines.find((x: any) => x.id === l.salesLineId); return { ...l, description: s?.description, unit: s?.unit }; }),
    })),
  });
});
sales.get('/deliveries/assignees', can('delivery.manage'), async (_req, res) => {
  res.json(await db.user.findMany({ where: { active: true, role: 'DELIVERY_EXECUTIVE' }, select: { id: true, name: true } }));
});
sales.get('/deliveries/deliverable/:invoiceId', can('delivery.manage'), async (req, res) => {
  const r = await deliverable(db, idParam(req, 'invoiceId'));
  assertWarehouse(req.user, r.invoice.warehouseId);
  res.json(r.lines);
});
sales.post('/deliveries', can('delivery.manage'), async (req, res) => {
  const body = parse(z.object({ invoiceId: z.number().int(), date: zDate.optional(), notes: text.optional(), lines: z.array(z.object({ salesLineId: z.number().int(), qty: num })).min(1) }), req.body);
  res.status(201).json(await tx((t) => createDelivery(t, req.user, { ...body, date: docDate(body.date) })));
});
sales.post('/deliveries/:id/advance', can('delivery.manage', 'delivery.update'), async (req, res) => {
  const body = parse(z.object({ action: z.enum(['next', 'cancel', 'deliver']), assigneeId: z.coerce.number().int().optional(), vehicleNo: text.optional(), driverName: text.optional(), delivered: z.array(z.object({ lineId: z.number().int(), qty: num })).optional() }), req.body);
  res.json(await tx((t) => advanceDelivery(t, req.user, idParam(req), body)));
});
