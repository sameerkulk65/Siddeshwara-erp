import { Router } from 'express';
import { z } from 'zod';
import { db } from '../db.js';
import { can, warehouseFilter } from '../lib/auth.js';
import { addDays, fyStart, getSettings, isoDate, parse, today } from '../lib/common.js';
import { D, r2, sum } from '../lib/money.js';
import { ageing, salesDocuments } from '../reports/definitions.js';
import { stockSummary } from '../reports/stock.js';

export const dashboard = Router();

dashboard.get('/dashboard', can('dashboard.view'), async (req, res) => {
  const { warehouseId: requested } = parse(z.object({ warehouseId: z.coerce.number().int().positive().optional() }), req.query);
  const u = req.user;
  const warehouseId = warehouseFilter(u, requested);
  const now = today();
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const yearStart = fyStart(now);
  const chartStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 11, 1));
  const since = chartStart < yearStart ? chartStart : yearStart;
  const has = (p: string) => u.permissions.has(p);
  const out: Record<string, any> = { asOf: isoDate(now), financialYearStart: isoDate(yearStart) };

  const warehouses = await db.warehouse.findMany({ where: { id: warehouseId }, orderBy: { name: 'asc' } });
  const batches = await db.stockBatch.findMany({ where: { warehouseId, qty: { gt: 0 } }, include: { product: true } });

  let docs: any[] = [], purchases: { date: Date; total: any }[] = [];
  if (has('sales.view')) {
    docs = await salesDocuments({ from: since, to: now, warehouseId: requested }, u);
    const total = (from: Date) => sum(docs.filter((d) => d.date >= from).map((d) => d.total));
    out.sales = { today: total(now), month: total(monthStart), year: total(yearStart) };

    const yearDocs = docs.filter((d) => d.date >= yearStart);
    const retail = new Map<number, { name: string; total: any }>();
    const prod = new Map<number, { name: string; total: any }>();
    for (const d of yearDocs) {
      const r = retail.get(d.retailerId) ?? { name: d.retailer.shopName, total: D(0) };
      r.total = r.total.plus(d.total); retail.set(d.retailerId, r);
      for (const l of d.lines) {
        if (!l.productId) continue;
        const p = prod.get(l.productId) ?? { name: l.description, total: D(0) };
        p.total = p.total.plus(l.total); prod.set(l.productId, p);
      }
    }
    const top = (m: Map<number, { name: string; total: any }>) => [...m.values()].sort((a, b) => b.total.cmp(a.total)).slice(0, 5);
    out.topRetailers = top(retail);
    out.topProducts = top(prod);
  }
  if (has('purchase.view')) {
    const inv = await db.purchaseInvoice.findMany({ where: { warehouseId, date: { gte: since, lte: now } } });
    const ret = await db.purchaseReturn.findMany({ where: { warehouseId, date: { gte: since, lte: now } } });
    purchases = [...inv.map((i) => ({ date: i.date, total: i.total })), ...ret.map((r) => ({ date: r.date, total: r.total.neg() }))];
    const total = (from: Date) => sum(purchases.filter((d) => d.date >= from).map((d) => d.total));
    out.purchases = { today: total(now), month: total(monthStart), year: total(yearStart) };
  }
  if (has('sales.view') || has('purchase.view')) {
    out.chart = Array.from({ length: 12 }, (_, i) => {
      const m = new Date(Date.UTC(chartStart.getUTCFullYear(), chartStart.getUTCMonth() + i, 1));
      const key = isoDate(m).slice(0, 7);
      const of = (list: { date: Date; total: any }[]) => Number(sum(list.filter((d) => isoDate(d.date).startsWith(key)).map((d) => d.total)));
      return { month: m.toLocaleString('en-IN', { month: 'short', year: '2-digit', timeZone: 'UTC' }), ...(has('sales.view') ? { sales: of(docs) } : {}), ...(has('purchase.view') ? { purchases: of(purchases) } : {}) };
    });
  }
  if (has('payment.view')) {
    out.receivable = (await ageing(now, warehouseId, 'IN')).totals!.net;
    if (has('purchase.view') || has('payment.pay')) out.payable = (await ageing(now, warehouseId, 'OUT')).totals!.net;
  }
  if (has('inventory.view')) {
    const value = (list: typeof batches) => sum(list.map((b) => r2(b.qty.times(b.unitCost))));
    out.inventoryValue = value(batches);
    out.warehouseStock = warehouses.map((w) => {
      const own = batches.filter((b) => b.warehouseId === w.id);
      return { name: w.name, value: Number(value(own)), products: new Set(own.filter((b) => !b.damaged).map((b) => b.productId)).size };
    });
    out.lowStock = (await stockSummary({ warehouseId })).filter((s) => s.low).slice(0, 10);
    const limit = addDays(now, (await getSettings()).inventory.expiryAlertDays);
    const names = new Map(warehouses.map((w) => [w.id, w.name]));
    out.expiring = batches.filter((b) => b.expiryDate && b.expiryDate <= limit).sort((a, b) => a.expiryDate!.getTime() - b.expiryDate!.getTime()).slice(0, 10)
      .map((b) => ({ name: b.product.name, batchNo: b.batchNo, warehouse: names.get(b.warehouseId), qty: b.qty, unit: b.product.baseUnit, expiryDate: b.expiryDate, expired: b.expiryDate! < now }));
  }

  const recent: { date: Date; at: Date; type: string; number: string; amount: any }[] = [];
  const take = { orderBy: [{ date: 'desc' as const }, { createdAt: 'desc' as const }], take: 10 };
  if (has('sales.view')) for (const x of await db.salesInvoice.findMany({ where: { warehouseId }, ...take })) recent.push({ date: x.date, at: x.createdAt, type: x.docType === 'INVOICE' ? 'Sale' : 'Debit note', number: x.number, amount: x.total });
  if (has('purchase.view')) for (const x of await db.purchaseInvoice.findMany({ where: { warehouseId }, ...take })) recent.push({ date: x.date, at: x.createdAt, type: 'Purchase', number: x.number, amount: x.total });
  if (has('payment.view')) for (const x of await db.payment.findMany({ where: { warehouseId, reversedAt: null }, ...take })) recent.push({ date: x.date, at: x.createdAt, type: x.direction === 'IN' ? 'Receipt' : 'Payment', number: x.number, amount: x.amount });
  // Newest document date first; entry time breaks ties.
  out.recent = recent.sort((a, b) => b.date.getTime() - a.date.getTime() || b.at.getTime() - a.at.getTime()).slice(0, 10);
  res.json(out);
});
