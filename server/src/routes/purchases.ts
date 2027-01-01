import { Router } from 'express';
import path from 'node:path';
import { z } from 'zod';
import { config } from '../config.js';
import { db, tx } from '../db.js';
import { assertWarehouse, can, warehouseFilter } from '../lib/auth.js';
import { dateRange, docDate, idParam, like, listQuery, paginate, parse, zDate } from '../lib/common.js';
import { decorate, decorateOne } from '../lib/decorate.js';
import { notFound } from '../lib/errors.js';
import { saveAttachment, upload } from '../lib/upload.js';
import * as svc from '../services/purchases.js';

export const purchases = Router();
const num = z.coerce.number().min(0);
const text = z.string().trim().max(500);

function filters(req: any, extra: (q: string) => any[]) {
  const q = parse(listQuery, req.query);
  const where: any = { warehouseId: warehouseFilter(req.user, q.warehouseId), date: dateRange(q), supplierId: q.supplierId };
  if (q.status) where.status = q.status;
  if (q.q) where.OR = extra(q.q);
  return { q, where };
}
const list = async (model: any, where: any, q: any, include?: any) => {
  const page = await paginate(model, { where, include, orderBy: { id: 'desc' } }, q);
  return { ...page, rows: await decorate(page.rows as any[]) };
};

purchases.get('/purchase-orders', can('purchase.view', 'grn.create'), async (req, res) => {
  const { q, where } = filters(req, (s) => [{ number: like(s) }, { supplier: { name: like(s) } }]);
  res.json(await list(db.purchaseOrder, where, q));
});
purchases.get('/purchase-orders/:id', can('purchase.view', 'grn.create'), async (req, res) => {
  const po = await db.purchaseOrder.findUnique({ where: { id: idParam(req) }, include: { lines: true, grns: true } });
  if (!po) throw notFound('Purchase order');
  assertWarehouse(req.user, po.warehouseId);
  const lines = await Promise.all((await decorate(po.lines)).map(async (l) => {
    const p = await db.product.findUniqueOrThrow({ where: { id: l.productId } });
    return { ...l, trackBatch: p.trackBatch, trackExpiry: p.trackExpiry, pendingQty: l.qty.minus(l.receivedQty) };
  }));
  res.json({ ...(await decorateOne(po)), lines });
});
purchases.post('/purchase-orders', can('purchase.manage'), async (req, res) => {
  const body = parse(z.object({
    supplierId: z.number().int(), warehouseId: z.number().int(), date: zDate.optional(), expectedDate: zDate.optional(), notes: text.optional(),
    lines: z.array(z.object({ productId: z.number().int(), unit: z.string(), qty: z.coerce.number().positive(), rate: num, gstRate: num.max(100).optional() })).min(1),
  }), req.body);
  res.status(201).json(await tx((t) => svc.createPurchaseOrder(t, req.user, { ...body, date: docDate(body.date) })));
});
purchases.post('/purchase-orders/:id/:action', can('purchase.manage'), async (req, res) => {
  const action = parse(z.enum(['approve', 'cancel']), req.params.action);
  res.json(await tx((t) => svc.setPoStatus(t, req.user, idParam(req), action)));
});

purchases.get('/grns', can('purchase.view', 'grn.create'), async (req, res) => {
  const { q, where } = filters(req, (s) => [{ number: like(s) }, { supplierChallanNo: like(s) }, { po: { number: like(s) } }]);
  res.json(await list(db.grn, where, q, { po: { select: { number: true } }, invoice: { select: { number: true } } }));
});
purchases.get('/grns/:id', can('purchase.view', 'grn.create'), async (req, res) => {
  const grn = await db.grn.findUnique({ where: { id: idParam(req) }, include: { lines: true, po: true, invoice: true } });
  if (!grn) throw notFound('GRN');
  assertWarehouse(req.user, grn.warehouseId);
  res.json({ ...(await decorateOne(grn)), lines: await decorate(grn.lines) });
});
purchases.post('/grns', can('grn.create'), async (req, res) => {
  const body = parse(z.object({
    poId: z.number().int(), date: zDate.optional(), supplierChallanNo: text.optional(), notes: text.optional(),
    lines: z.array(z.object({ poLineId: z.number().int(), receivedQty: num, rejectedQty: num.default(0), rejectReason: text.optional(), batchNo: z.string().trim().max(40).optional(), expiryDate: zDate.optional() })).min(1),
  }), req.body);
  res.status(201).json(await tx((t) => svc.receiveGoods(t, req.user, { ...body, date: docDate(body.date) })));
});

purchases.get('/purchase-invoices', can('purchase.view'), async (req, res) => {
  const { q, where } = filters(req, (s) => [{ number: like(s) }, { supplierInvoiceNo: like(s) }]);
  const page = await list(db.purchaseInvoice, where, q);
  res.json({ ...page, rows: page.rows.map((r: any) => ({ ...r, outstanding: r.total.minus(r.paid).minus(r.returned) })) });
});
purchases.get('/purchase-invoices/:id', can('purchase.view'), async (req, res) => {
  const inv = await db.purchaseInvoice.findUnique({ where: { id: idParam(req) }, include: { grn: { include: { lines: true } }, returns: true, allocations: { include: { payment: true } } } });
  if (!inv) throw notFound('Purchase invoice');
  assertWarehouse(req.user, inv.warehouseId);
  const attachments = await db.attachment.findMany({ where: { entity: 'purchase-invoice', entityId: inv.id } });
  res.json({ ...(await decorateOne(inv)), outstanding: inv.total.minus(inv.paid).minus(inv.returned), lines: await decorate(inv.grn.lines), attachments });
});
purchases.post('/purchase-invoices', can('purchaseinvoice.create'), async (req, res) => {
  const body = parse(z.object({ grnId: z.number().int(), supplierInvoiceNo: z.string().trim().min(1).max(40), date: zDate.optional(), dueDate: zDate.optional(), taxable: num.optional(), tax: num.optional() }), req.body);
  res.status(201).json(await tx((t) => svc.createPurchaseInvoice(t, req.user, { ...body, date: docDate(body.date) })));
});
purchases.post('/purchase-invoices/:id/attachment', can('purchaseinvoice.create'), upload, async (req, res) => {
  const inv = await db.purchaseInvoice.findUnique({ where: { id: idParam(req) } });
  if (!inv) throw notFound('Purchase invoice');
  assertWarehouse(req.user, inv.warehouseId);
  res.status(201).json(await saveAttachment(req.file, 'purchase-invoice', inv.id, req.user.id));
});
purchases.get('/attachments/:id', can('purchase.view'), async (req, res) => {
  const a = await db.attachment.findUnique({ where: { id: idParam(req) } });
  if (!a) throw notFound('Attachment');
  const inv = await db.purchaseInvoice.findUnique({ where: { id: a.entityId } });
  if (!inv) throw notFound('Attachment');
  assertWarehouse(req.user, inv.warehouseId);
  res.download(path.resolve(config.uploadDir, a.storedName), a.originalName);
});

purchases.get('/purchase-returns', can('purchase.view'), async (req, res) => {
  const { q, where } = filters(req, (s) => [{ number: like(s) }, { reason: like(s) }, { invoice: { number: like(s) } }]);
  res.json(await list(db.purchaseReturn, where, q, { invoice: { select: { number: true } } }));
});
purchases.post('/purchase-returns', can('purchasereturn.create'), async (req, res) => {
  const body = parse(z.object({ invoiceId: z.number().int(), date: zDate.optional(), reason: text.min(3), lines: z.array(z.object({ grnLineId: z.number().int(), qty: num })).min(1) }), req.body);
  res.status(201).json(await tx((t) => svc.createPurchaseReturn(t, req.user, { ...body, date: docDate(body.date) })));
});
