import { db } from '../db.js';
import { warehouseFilter, type AuthUser } from '../lib/auth.js';
import { addDays, dateRange, fyStart, getSettings, isoDate, today } from '../lib/common.js';
import { bad } from '../lib/errors.js';
import { D, r2, sum } from '../lib/money.js';
import { ACC } from '../services/accounting.js';
import { stockSummary } from './stock.js';

export type ColType = 'text' | 'money' | 'qty' | 'date';
export interface Column { key: string; label: string; type: ColType }
export interface ReportResult { columns: Column[]; rows: Record<string, any>[]; totals?: Record<string, any> }
export type Filter = 'from' | 'to' | 'warehouseId' | 'productId' | 'retailerId' | 'supplierId';
export interface Params { from: Date; to: Date; warehouseId?: number; productId?: number; retailerId?: number; supplierId?: number }
export interface Report {
  key: string; title: string; group: string; filters: Filter[];
  /** Company-wide reports are limited to users with access to every warehouse. */
  companyWide?: boolean;
  run: (p: Params, user: AuthUser) => Promise<ReportResult>;
}

const cols = (spec: string): Column[] => spec.split('|').map((s) => { const [key, label, type] = s.split(':'); return { key, label, type: (type as ColType) ?? 'text' }; });
/** Totals every money column, plus any quantity columns named. */
function result(columns: Column[], rows: Record<string, any>[], qtyTotals: string[] = []): ReportResult {
  const totals: Record<string, any> = {};
  for (const c of columns) if (c.type === 'money' || qtyTotals.includes(c.key)) totals[c.key] = sum(rows.map((r) => r[c.key] ?? 0));
  return { columns, rows, totals };
}
function groupRows<T>(items: T[], key: (i: T) => string, init: (i: T) => Record<string, any>, add: (row: any, i: T) => void) {
  const map = new Map<string, any>();
  for (const i of items) {
    const k = key(i);
    if (!map.has(k)) map.set(k, init(i));
    add(map.get(k), i);
  }
  return [...map.values()];
}
const names = async () => ({
  warehouse: new Map((await db.warehouse.findMany()).map((w) => [w.id, w.name])),
  supplier: new Map((await db.supplier.findMany()).map((s) => [s.id, s.name])),
  retailer: new Map((await db.retailer.findMany()).map((r) => [r.id, r.shopName])),
  product: new Map((await db.product.findMany()).map((p) => [p.id, p])),
});

const salesWhere = (p: Params, u: AuthUser) => ({ date: dateRange(p), warehouseId: warehouseFilter(u, p.warehouseId), retailerId: p.retailerId });

/** Invoices and debit notes as positive documents, credit notes as negative ones. */
export async function salesDocuments(p: Params, u: AuthUser) {
  const [invoices, notes] = await Promise.all([
    db.salesInvoice.findMany({ where: salesWhere(p, u), include: { lines: true, retailer: true }, orderBy: [{ date: 'asc' }, { id: 'asc' }] }),
    db.creditNote.findMany({ where: salesWhere(p, u), include: { lines: true, invoice: { include: { retailer: true } } }, orderBy: [{ date: 'asc' }, { id: 'asc' }] }),
  ]);
  const neg = (o: any, keys: string[]) => Object.fromEntries(keys.map((k) => [k, D(o[k] ?? 0).neg()]));
  return [
    ...invoices.map((i) => ({ ...i, type: i.docType === 'INVOICE' ? 'Invoice' : 'Debit note', retailer: i.retailer, interState: i.interState })),
    ...notes.map((n) => ({
      ...n, ...neg(n, ['taxable', 'cgst', 'sgst', 'igst', 'roundOff', 'total']), type: 'Credit note', retailer: n.invoice.retailer, interState: n.invoice.interState, cogs: sum(n.lines.map((l) => l.cost)).neg(),
      lines: n.lines.map((l) => ({ ...l, ...neg(l, ['qty', 'taxable', 'cgst', 'sgst', 'igst', 'total']), cogs: D(l.cost).neg(), factor: D(1) })),
    })),
  ] as any[];
}

const period = (key: string, title: string, length: number): Report => ({
  key, title, group: 'Sales', filters: ['from', 'to', 'warehouseId'],
  run: async (p, u) => {
    const rows = groupRows(await salesDocuments(p, u), (d) => isoDate(d.date).slice(0, length), (d) => ({ period: isoDate(d.date).slice(0, length), documents: 0, taxable: D(0), tax: D(0), total: D(0) }),
      (r, d) => { r.documents++; r.taxable = r.taxable.plus(d.taxable); r.tax = r.tax.plus(d.cgst).plus(d.sgst).plus(d.igst); r.total = r.total.plus(d.total); });
    return result(cols('period:Period|documents:Documents:qty|taxable:Taxable:money|tax:GST:money|total:Net sales:money'), rows.sort((a, b) => a.period.localeCompare(b.period)), ['documents']);
  },
});

/** Sales lines netted of returns, grouped by product. */
async function productSales(p: Params, u: AuthUser) {
  const n = await names();
  const lines = (await salesDocuments(p, u)).flatMap((d) => d.lines.filter((l: any) => l.productId && (!p.productId || l.productId === p.productId)).map((l: any) => ({ ...l, date: d.date })));
  // Credit-note quantities are in the unit of the original invoice line.
  const originals = new Map((await db.salesLine.findMany({ where: { id: { in: lines.map((l) => l.salesLineId).filter(Boolean) } } })).map((l) => [l.id, l.factor]));
  return groupRows(lines, (l) => String(l.productId), (l) => { const pr = n.product.get(l.productId)!; return { productId: pr.id, sku: pr.sku, name: pr.name, unit: pr.baseUnit, qty: D(0), taxable: D(0), cost: D(0) }; },
    (r, l) => { r.qty = r.qty.plus(D(l.qty).times(originals.get(l.salesLineId) ?? l.factor)); r.taxable = r.taxable.plus(l.taxable); r.cost = r.cost.plus(l.cogs); })
    .map((r) => ({ ...r, profit: r.taxable.minus(r.cost), margin: r.taxable.isZero() ? D(0) : r2(r.taxable.minus(r.cost).times(100).div(r.taxable)) }));
}

export async function ageing(asOf: Date, warehouseId: any, direction: 'IN' | 'OUT') {
  const docs = direction === 'IN'
    ? (await db.salesInvoice.findMany({ where: { warehouseId } })).map((i) => ({ party: i.retailerId, due: i.dueDate, balance: i.total.minus(i.paid).minus(i.credited) }))
    : (await db.purchaseInvoice.findMany({ where: { warehouseId } })).map((i) => ({ party: i.supplierId, due: i.dueDate, balance: i.total.minus(i.paid).minus(i.returned) }));
  const adv = await db.payment.findMany({ where: { direction, reversedAt: null, unallocated: { gt: 0 }, warehouseId: warehouseId === undefined ? undefined : warehouseId } });
  const n = await names();
  const row = (party: number) => ({ party: (direction === 'IN' ? n.retailer : n.supplier).get(party), current: D(0), d30: D(0), d60: D(0), d90: D(0), over: D(0), advance: D(0), net: D(0) });
  const map = new Map<number, ReturnType<typeof row>>();
  const get = (id: number) => map.get(id) ?? map.set(id, row(id)).get(id)!;
  for (const d of docs) {
    if (d.balance.lte(0)) continue;
    const days = Math.floor((asOf.getTime() - d.due.getTime()) / 86400000);
    const bucket = days <= 0 ? 'current' : days <= 30 ? 'd30' : days <= 60 ? 'd60' : days <= 90 ? 'd90' : 'over';
    const r = get(d.party);
    r[bucket] = r[bucket].plus(d.balance); r.net = r.net.plus(d.balance);
  }
  for (const a of adv) { const r = get((a.retailerId ?? a.supplierId)!); r.advance = r.advance.plus(a.unallocated); r.net = r.net.minus(a.unallocated); }
  return result(cols(`party:${direction === 'IN' ? 'Retailer' : 'Supplier'}|current:Not due:money|d30:1-30 days:money|d60:31-60 days:money|d90:61-90 days:money|over:90+ days:money|advance:Less advance:money|net:Net outstanding:money`), [...map.values()].sort((a, b) => b.net.cmp(a.net)));
}

// ---- accounting ----
export async function balances(range: { gte?: Date; lte?: Date }) {
  const sums = await db.journalLine.groupBy({ by: ['accountId'], where: { entry: { date: range } }, _sum: { debit: true, credit: true } });
  const accounts = await db.account.findMany({ orderBy: { code: 'asc' } });
  return accounts.map((a) => { const s = sums.find((x) => x.accountId === a.id); return { ...a, net: D(s?._sum.debit ?? 0).minus(s?._sum.credit ?? 0) }; }).filter((a) => !a.net.isZero());
}

async function ledger(p: Params, where: any, sign = 1) {
  const opening = await db.journalLine.aggregate({ where: { ...where, entry: { date: { lt: p.from } } }, _sum: { debit: true, credit: true } });
  let balance = D(opening._sum.debit ?? 0).minus(opening._sum.credit ?? 0).times(sign);
  const lines = await db.journalLine.findMany({ where: { ...where, entry: { date: dateRange(p) } }, include: { entry: true, account: true }, orderBy: [{ entry: { date: 'asc' } }, { id: 'asc' }] });
  const rows: any[] = [{ date: p.from, number: '', narration: 'Opening balance', account: '', debit: D(0), credit: D(0), balance }];
  for (const l of lines) {
    balance = balance.plus(l.debit.minus(l.credit).times(sign));
    rows.push({ date: l.entry.date, number: l.entry.number, narration: l.entry.narration, account: l.account.name, debit: l.debit, credit: l.credit, balance });
  }
  const r = result(cols('date:Date:date|number:Voucher|narration:Narration|account:Account|debit:Debit:money|credit:Credit:money|balance:Balance:money'), rows);
  r.totals!.balance = balance;
  return r;
}
const accountIds = async (where: any) => (await db.account.findMany({ where })).map((a) => a.id);

const acct = (key: string, title: string, filters: Filter[], run: Report['run']): Report => ({ key, title, group: 'Accounting', filters, companyWide: true, run });

export const REPORTS: Report[] = [
  period('sales-daily', 'Daily sales', 10),
  period('sales-monthly', 'Monthly sales', 7),
  period('sales-yearly', 'Yearly sales', 4),
  { key: 'sales-register', title: 'Sales register', group: 'Sales', filters: ['from', 'to', 'warehouseId', 'retailerId'], run: async (p, u) =>
    result(cols('date:Date:date|number:Number|type:Type|party:Retailer|taxable:Taxable:money|cgst:CGST:money|sgst:SGST:money|igst:IGST:money|total:Total:money'),
      (await salesDocuments(p, u)).map((d) => ({ ...d, party: d.retailer.shopName })).sort((a, b) => a.date - b.date)) },
  { key: 'product-sales', title: 'Product-wise sales', group: 'Sales', filters: ['from', 'to', 'warehouseId', 'productId'], run: async (p, u) =>
    result(cols('sku:SKU|name:Product|qty:Net quantity:qty|unit:Unit|taxable:Net sales:money'), (await productSales(p, u)).sort((a, b) => b.taxable.cmp(a.taxable))) },
  { key: 'retailer-sales', title: 'Retailer-wise sales', group: 'Sales', filters: ['from', 'to', 'warehouseId', 'retailerId'], run: async (p, u) =>
    result(cols('party:Retailer|documents:Documents:qty|taxable:Taxable:money|total:Net sales:money'),
      groupRows(await salesDocuments(p, u), (d) => String(d.retailerId), (d) => ({ party: d.retailer.shopName, documents: 0, taxable: D(0), total: D(0) }), (r, d) => { r.documents++; r.taxable = r.taxable.plus(d.taxable); r.total = r.total.plus(d.total); }).sort((a, b) => b.total.cmp(a.total))) },
  { key: 'delivery-pending', title: 'Pending deliveries', group: 'Sales', filters: ['warehouseId'], run: async (p, u) => {
    const n = await names();
    const invoices = await db.salesInvoice.findMany({ where: { docType: 'INVOICE', warehouseId: warehouseFilter(u, p.warehouseId) }, include: { lines: true }, orderBy: { date: 'asc' } });
    return result(cols('date:Invoice date:date|number:Invoice|party:Retailer|warehouse:Warehouse|name:Product|pending:Pending:qty|unit:Unit'),
      invoices.flatMap((i) => i.lines.map((l) => ({ date: i.date, number: i.number, party: n.retailer.get(i.retailerId), warehouse: n.warehouse.get(i.warehouseId), name: l.description, pending: l.qty.minus(l.deliveredQty).minus(l.returnedQty), unit: l.unit }))).filter((r) => r.pending.gt(0)));
  } },

  { key: 'purchase-register', title: 'Purchase register', group: 'Purchases', filters: ['from', 'to', 'warehouseId', 'supplierId'], run: async (p, u) => {
    const n = await names();
    const where = { date: dateRange(p), warehouseId: warehouseFilter(u, p.warehouseId), supplierId: p.supplierId };
    const inv = await db.purchaseInvoice.findMany({ where });
    const ret = await db.purchaseReturn.findMany({ where });
    return result(cols('date:Date:date|number:Number|ref:Supplier ref|party:Supplier|taxable:Taxable:money|cgst:CGST:money|sgst:SGST:money|igst:IGST:money|total:Total:money'), [
      ...inv.map((i) => ({ ...i, ref: i.supplierInvoiceNo, party: n.supplier.get(i.supplierId) })),
      ...ret.map((r) => ({ date: r.date, number: r.number, ref: 'Return', party: n.supplier.get(r.supplierId), taxable: r.taxable.neg(), cgst: r.cgst.neg(), sgst: r.sgst.neg(), igst: r.igst.neg(), total: r.total.neg() })),
    ].sort((a, b) => a.date.getTime() - b.date.getTime()));
  } },
  { key: 'supplier-purchases', title: 'Supplier-wise purchases', group: 'Purchases', filters: ['from', 'to', 'warehouseId', 'supplierId'], run: async (p, u) => {
    const n = await names();
    const inv = await db.purchaseInvoice.findMany({ where: { date: dateRange(p), warehouseId: warehouseFilter(u, p.warehouseId), supplierId: p.supplierId } });
    return result(cols('party:Supplier|invoices:Invoices:qty|taxable:Taxable:money|total:Total:money|returned:Returned:money'),
      groupRows(inv, (i) => String(i.supplierId), (i) => ({ party: n.supplier.get(i.supplierId), invoices: 0, taxable: D(0), total: D(0), returned: D(0) }), (r, i) => { r.invoices++; r.taxable = r.taxable.plus(i.taxable); r.total = r.total.plus(i.total); r.returned = r.returned.plus(i.returned); }));
  } },

  { key: 'warehouse-stock', title: 'Warehouse-wise stock', group: 'Inventory', filters: ['warehouseId', 'productId'], run: async (p, u) => {
    const ws = await db.warehouse.findMany({ where: { id: warehouseFilter(u, p.warehouseId) }, orderBy: { name: 'asc' } });
    const rows = [];
    for (const w of ws) for (const s of await stockSummary({ warehouseId: w.id, productId: p.productId })) if (s.qty.gt(0) || s.damaged.gt(0)) rows.push({ warehouse: w.name, ...s });
    return result(cols('warehouse:Warehouse|sku:SKU|name:Product|qty:Saleable:qty|damaged:Damaged:qty|unit:Unit|value:Value:money'), rows);
  } },
  { key: 'inventory-valuation', title: 'Inventory valuation (FIFO layers)', group: 'Inventory', filters: ['warehouseId', 'productId'], run: async (p, u) =>
    result(cols('sku:SKU|name:Product|category:Category|qty:Saleable:qty|damaged:Damaged:qty|unit:Unit|value:Value:money'),
      (await stockSummary({ warehouseId: warehouseFilter(u, p.warehouseId), productId: p.productId })).filter((s) => s.value.gt(0))) },
  { key: 'stock-movement', title: 'Stock movement', group: 'Inventory', filters: ['from', 'to', 'warehouseId', 'productId'], run: async (p, u) => {
    const n = await names();
    const m = await db.stockMovement.findMany({ where: { date: dateRange(p), warehouseId: warehouseFilter(u, p.warehouseId), productId: p.productId }, include: { batch: true }, orderBy: { id: 'asc' } });
    return result(cols('date:Date:date|type:Type|ref:Reference|warehouse:Warehouse|name:Product|batch:Batch|qty:Quantity:qty|unit:Unit|value:Value:money'),
      m.map((x) => ({ date: x.date, type: x.type.replaceAll('_', ' '), ref: x.refNo, warehouse: n.warehouse.get(x.warehouseId), name: n.product.get(x.productId)!.name, batch: x.batch.batchNo, qty: x.qty, unit: n.product.get(x.productId)!.baseUnit, value: r2(x.qty.times(x.unitCost)) })));
  } },
  { key: 'expiry', title: 'Expiry report', group: 'Inventory', filters: ['to', 'warehouseId', 'productId'], run: async (p, u) => {
    const n = await names();
    const days = (await getSettings()).inventory.expiryAlertDays;
    const limit = p.to > today() ? p.to : addDays(today(), days);
    const b = await db.stockBatch.findMany({ where: { qty: { gt: 0 }, expiryDate: { lte: limit }, warehouseId: warehouseFilter(u, p.warehouseId), productId: p.productId }, orderBy: { expiryDate: 'asc' } });
    return result(cols('expiry:Expiry:date|status:Status|warehouse:Warehouse|name:Product|batch:Batch|qty:Quantity:qty|unit:Unit|value:Value:money'),
      b.map((x) => ({ expiry: x.expiryDate, status: x.expiryDate! < today() ? 'Expired' : x.damaged ? 'Damaged' : 'Expiring', warehouse: n.warehouse.get(x.warehouseId), name: n.product.get(x.productId)!.name, batch: x.batchNo, qty: x.qty, unit: n.product.get(x.productId)!.baseUnit, value: r2(x.qty.times(x.unitCost)) })));
  } },
  { key: 'low-stock', title: 'Low stock', group: 'Inventory', filters: ['warehouseId'], run: async (p, u) =>
    result(cols('sku:SKU|name:Product|category:Category|qty:In stock:qty|minStock:Minimum:qty|unit:Unit'), (await stockSummary({ warehouseId: warehouseFilter(u, p.warehouseId) })).filter((s) => s.low)) },
  { key: 'product-velocity', title: 'Fast and slow moving products', group: 'Inventory', filters: ['from', 'to', 'warehouseId'], run: async (p, u) => {
    const sold = await productSales(p, u);
    const stock = await stockSummary({ warehouseId: warehouseFilter(u, p.warehouseId) });
    const days = Math.max(1, Math.round((Math.min(p.to.getTime(), today().getTime()) - p.from.getTime()) / 86400000) + 1);
    const rows = stock.map((s) => {
      const q = sold.find((x) => x.productId === s.productId)?.qty ?? D(0);
      const perDay = r2(q.div(days));
      return { sku: s.sku, name: s.name, sold: q, perDay, stock: s.qty, unit: s.unit, cover: q.gt(0) ? `${s.qty.div(q.div(days)).toFixed(0)} days` : 'No sales', rank: q.gt(0) ? 1 : 0 };
    }).filter((r) => r.sold.gt(0) || r.stock.gt(0)).sort((a, b) => b.sold.cmp(a.sold));
    const fast = Math.ceil(rows.filter((r) => r.rank).length / 3);
    return result(cols('sku:SKU|name:Product|movement:Movement|sold:Sold:qty|perDay:Per day:qty|stock:In stock:qty|unit:Unit|cover:Stock cover'),
      rows.map((r, i) => ({ ...r, movement: !r.rank ? 'Non-moving' : i < fast ? 'Fast' : i >= rows.filter((x) => x.rank).length - fast ? 'Slow' : 'Medium' })));
  } },

  { key: 'retailer-outstanding', title: 'Retailer outstanding and ageing', group: 'Outstanding', filters: ['warehouseId'], run: (p, u) => ageing(today(), warehouseFilter(u, p.warehouseId), 'IN') },
  { key: 'supplier-outstanding', title: 'Supplier outstanding and ageing', group: 'Outstanding', filters: ['warehouseId'], run: (p, u) => ageing(today(), warehouseFilter(u, p.warehouseId), 'OUT') },

  { key: 'gst-summary', title: 'GST summary (output vs input credit)', group: 'GST', filters: ['from', 'to'], companyWide: true, run: async (p) => {
    const acc = await balances({ gte: p.from, lte: p.to });
    const net = (code: string) => acc.find((a) => a.code === code)?.net ?? D(0);
    const rows = ([['CGST', ACC.OUT_CGST, ACC.IN_CGST], ['SGST', ACC.OUT_SGST, ACC.IN_SGST], ['IGST', ACC.OUT_IGST, ACC.IN_IGST]] as const)
      .map(([head, out, inn]) => ({ head, output: net(out).neg(), input: net(inn), payable: net(out).neg().minus(net(inn)) }));
    return result(cols('head:Tax head|output:Output tax:money|input:Input tax credit:money|payable:Net (negative = credit):money'), rows);
  } },
  { key: 'gst-outward', title: 'GST outward supplies (invoice and rate)', group: 'GST', filters: ['from', 'to', 'warehouseId'], run: async (p, u) =>
    result(cols('date:Date:date|number:Number|type:Type|supply:Supply|gstin:GSTIN|party:Retailer|pos:Place of supply|rate:GST %:qty|taxable:Taxable:money|cgst:CGST:money|sgst:SGST:money|igst:IGST:money'),
      (await salesDocuments(p, u)).flatMap((d) => groupRows(d.lines as any[], (l) => String(l.gstRate),
        (l) => ({ date: d.date, number: d.number, type: d.type, supply: d.retailer.gstin ? 'B2B' : 'B2C', gstin: d.retailer.gstin ?? '', party: d.retailer.shopName, pos: d.retailer.stateCode, rate: l.gstRate, taxable: D(0), cgst: D(0), sgst: D(0), igst: D(0) }),
        (r, l) => { for (const k of ['taxable', 'cgst', 'sgst', 'igst']) r[k] = r[k].plus(l[k]); }))) },
  { key: 'gst-hsn', title: 'HSN-wise summary', group: 'GST', filters: ['from', 'to', 'warehouseId'], run: async (p, u) =>
    result(cols('hsn:HSN|rate:GST %:qty|taxable:Taxable:money|cgst:CGST:money|sgst:SGST:money|igst:IGST:money|total:Total:money'),
      groupRows((await salesDocuments(p, u)).flatMap((d) => d.lines), (l: any) => `${l.hsn}|${l.gstRate}`, (l: any) => ({ hsn: l.hsn, rate: l.gstRate, taxable: D(0), cgst: D(0), sgst: D(0), igst: D(0), total: D(0) }),
        (r, l: any) => { for (const k of ['taxable', 'cgst', 'sgst', 'igst', 'total']) r[k] = r[k].plus(l[k]); })) },

  { key: 'expenses', title: 'Expense report', group: 'Finance', filters: ['from', 'to', 'warehouseId'], run: async (p, u) => {
    const n = await names();
    const accounts = new Map((await db.account.findMany()).map((a) => [a.id, a.name]));
    const e = await db.expense.findMany({ where: { date: dateRange(p), warehouseId: warehouseFilter(u, p.warehouseId) }, orderBy: { date: 'asc' } });
    return result(cols('date:Date:date|number:Number|head:Expense head|vendor:Vendor|warehouse:Warehouse|inputGst:Input GST:money|amount:Amount:money'),
      e.map((x) => ({ ...x, head: accounts.get(x.accountId), warehouse: x.warehouseId ? n.warehouse.get(x.warehouseId) : 'Company' })));
  } },
  { key: 'profitability', title: 'Product profitability', group: 'Finance', filters: ['from', 'to', 'warehouseId', 'productId'], run: async (p, u) => {
    const r = result(cols('sku:SKU|name:Product|taxable:Net sales:money|cost:Cost of goods:money|profit:Gross profit:money|margin:Margin %:qty'), (await productSales(p, u)).sort((a, b) => b.profit.cmp(a.profit)));
    return r;
  } },

  acct('trial-balance', 'Trial balance', ['to'], async (p) => result(cols('code:Code|name:Account|debit:Debit:money|credit:Credit:money'),
    (await balances({ lte: p.to })).map((a) => ({ code: a.code, name: a.name, debit: a.net.gt(0) ? a.net : D(0), credit: a.net.lt(0) ? a.net.neg() : D(0) })))),
  acct('profit-loss', 'Profit and loss statement', ['from', 'to'], async (p) => {
    const acc = await balances({ gte: p.from, lte: p.to });
    const rows: any[] = [];
    const income = acc.filter((a) => a.type === 'INCOME'), expense = acc.filter((a) => a.type === 'EXPENSE');
    const totalIncome = sum(income.map((a) => a.net.neg())), totalExpense = sum(expense.map((a) => a.net));
    for (const a of income) rows.push({ section: 'Income', name: a.name, amount: a.net.neg() });
    rows.push({ section: '', name: 'Total income', amount: totalIncome });
    for (const a of expense) rows.push({ section: 'Expenses', name: a.name, amount: a.net });
    rows.push({ section: '', name: 'Total expenses', amount: totalExpense });
    rows.push({ section: '', name: totalIncome.gte(totalExpense) ? 'Net profit' : 'Net loss', amount: totalIncome.minus(totalExpense) });
    return { columns: cols('section:Section|name:Particulars|amount:Amount:money'), rows };
  }),
  acct('balance-sheet', 'Balance sheet', ['to'], async (p) => {
    const acc = await balances({ lte: p.to });
    const rows: any[] = [];
    const section = (title: string, type: string, sign: number, extra: any[] = []) => {
      const items = [...acc.filter((a) => a.type === type).map((a) => ({ section: title, name: a.name, amount: a.net.times(sign) })), ...extra];
      const total = sum(items.map((i) => i.amount));
      rows.push(...items, { section: '', name: `Total ${title.toLowerCase()}`, amount: total });
      return total;
    };
    const earnings = sum(acc.filter((a) => a.type === 'INCOME' || a.type === 'EXPENSE').map((a) => a.net)).neg();
    const assets = section('Assets', 'ASSET', 1);
    const liabilities = section('Liabilities', 'LIABILITY', -1);
    const equity = section('Equity', 'EQUITY', -1, [{ section: 'Equity', name: 'Retained earnings', amount: earnings }]);
    rows.push({ section: '', name: 'Total liabilities and equity', amount: liabilities.plus(equity) }, { section: '', name: 'Difference', amount: assets.minus(liabilities).minus(equity) });
    return { columns: cols('section:Section|name:Particulars|amount:Amount:money'), rows };
  }),
  acct('cash-flow', 'Cash flow statement', ['from', 'to'], async (p) => {
    const money = await accountIds({ OR: [{ isCash: true }, { isBank: true }] });
    const opening = await db.journalLine.aggregate({ where: { accountId: { in: money }, entry: { date: { lt: p.from } } }, _sum: { debit: true, credit: true } });
    const entries = await db.journalEntry.findMany({ where: { date: { gte: p.from, lte: p.to }, lines: { some: { accountId: { in: money } } } }, include: { lines: { include: { account: true } } } });
    const flows = new Map<string, { section: string; name: string; amount: any }>();
    for (const e of entries) for (const l of e.lines) {
      if (money.includes(l.accountId)) continue;
      const a = l.account;
      const section = a.type === 'EQUITY' || (a.type === 'LIABILITY' && !a.system) ? 'Financing' : a.type === 'ASSET' && !a.system ? 'Investing' : 'Operating';
      const row = flows.get(a.name) ?? { section, name: a.name, amount: D(0) };
      // A credit on the other side of the entry means cash came in.
      row.amount = row.amount.plus(l.credit).minus(l.debit);
      flows.set(a.name, row);
    }
    const start = D(opening._sum.debit ?? 0).minus(opening._sum.credit ?? 0);
    const rows: any[] = [{ section: '', name: 'Opening cash and bank', amount: start }];
    let change = D(0);
    for (const s of ['Operating', 'Investing', 'Financing']) {
      const items = [...flows.values()].filter((f) => f.section === s && !f.amount.isZero());
      const total = sum(items.map((i) => i.amount));
      change = change.plus(total);
      rows.push(...items, { section: '', name: `Net cash from ${s.toLowerCase()} activities`, amount: total });
    }
    rows.push({ section: '', name: 'Closing cash and bank', amount: start.plus(change) });
    return { columns: cols('section:Activity|name:Particulars|amount:Inflow / (outflow):money'), rows };
  }),
  acct('cash-book', 'Cash book', ['from', 'to'], async (p) => ledger(p, { accountId: { in: await accountIds({ isCash: true }) } })),
  acct('bank-book', 'Bank book', ['from', 'to'], async (p) => ledger(p, { accountId: { in: await accountIds({ isBank: true }) } })),
  acct('general-ledger', 'General ledger', ['from', 'to'], async (p) => ledger(p, {})),
  acct('receivable-ledger', 'Accounts receivable ledger', ['from', 'to'], async (p) => ledger(p, { accountId: { in: await accountIds({ code: { in: [ACC.AR, ACC.RETAILER_ADV] } }) } })),
  acct('payable-ledger', 'Accounts payable ledger', ['from', 'to'], async (p) => ledger(p, { accountId: { in: await accountIds({ code: { in: [ACC.AP, ACC.SUPPLIER_ADV] } }) } }, -1)),
  { key: 'retailer-ledger', title: 'Retailer ledger', group: 'Outstanding', filters: ['from', 'to', 'retailerId'], companyWide: true, run: async (p) => {
    if (!p.retailerId) throw bad('Select a retailer.');
    return ledger(p, { retailerId: p.retailerId, accountId: { in: await accountIds({ code: { in: [ACC.AR, ACC.RETAILER_ADV] } }) } });
  } },
  { key: 'supplier-ledger', title: 'Supplier ledger', group: 'Outstanding', filters: ['from', 'to', 'supplierId'], companyWide: true, run: async (p) => {
    if (!p.supplierId) throw bad('Select a supplier.');
    return ledger(p, { supplierId: p.supplierId, accountId: { in: await accountIds({ code: { in: [ACC.AP, ACC.SUPPLIER_ADV] } }) } }, -1);
  } },
];

export const defaultFrom = () => fyStart(today());

