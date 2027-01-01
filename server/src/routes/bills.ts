import { Router, type Request, type Response } from 'express';
import { db } from '../db.js';
import { assertWarehouse, can } from '../lib/auth.js';
import { getSettings, idParam, isoDate } from '../lib/common.js';
import { decorate, decorateOne } from '../lib/decorate.js';
import { forbidden, notFound } from '../lib/errors.js';
import { D } from '../lib/money.js';
import { billPdf, type Bill } from '../reports/billPdf.js';
import { money } from '../reports/invoicePdf.js';

export const bills = Router();

const send = async (req: Request, res: Response, bill: Bill) => billPdf(res, await getSettings(), bill, req.query.download === '1');
const words = (s: string) => s.replaceAll('_', ' ');
const serial = { label: '#', width: 24 };
const supplierParty = (label: string, s: any) => ({ label, name: s.name, lines: [s.contactPerson, s.phone, [s.address, s.city].filter(Boolean).join(', '), `GSTIN: ${s.gstin || 'Unregistered'}`] });
const retailerParty = (label: string, r: any) => ({ label, name: r.shopName, lines: [`${r.ownerName}, ${r.phone}`, [r.address, r.city].filter(Boolean).join(', '), `GSTIN: ${r.gstin || 'Unregistered'}`] });

bills.get('/purchase-orders/:id/pdf', can('purchase.view', 'grn.create'), async (req, res) => {
  const po = await db.purchaseOrder.findUnique({ where: { id: idParam(req) }, include: { lines: true, supplier: true } });
  if (!po) throw notFound('Purchase order');
  assertWarehouse(req.user, po.warehouseId);
  const warehouse = await db.warehouse.findUniqueOrThrow({ where: { id: po.warehouseId } });
  const lines = await decorate(po.lines);
  await send(req, res, {
    title: 'PURCHASE ORDER', number: po.number,
    meta: [['No', po.number], ['Date', isoDate(po.date)], ['Expected by', po.expectedDate && isoDate(po.expectedDate)], ['Status', words(po.status)]],
    party: supplierParty('Supplier', po.supplier),
    columns: [serial, { label: 'Item', width: 219 }, { label: 'Qty', width: 70, align: 'right' }, { label: 'Rate', width: 75, align: 'right' }, { label: 'GST %', width: 45, align: 'right' }, { label: 'Value', width: 90, align: 'right' }],
    rows: lines.map((l, i) => [String(i + 1), l.productName, `${Number(l.qty)} ${l.unit}`, money(l.rate), String(Number(l.gstRate)), money(D(l.qty).times(l.rate))]),
    totals: [['Taxable value', po.taxable], ['GST', po.tax]], grand: po.total,
    notes: [`Deliver to: ${warehouse.name}, ${warehouse.address}`, po.notes ? `Notes: ${po.notes}` : ''], signatures: ['Prepared by', 'Authorised Signatory'],
  });
});

bills.get('/purchase-invoices/:id/pdf', can('purchase.view'), async (req, res) => {
  const inv = await db.purchaseInvoice.findUnique({ where: { id: idParam(req) }, include: { grn: { include: { lines: true } } } });
  if (!inv) throw notFound('Purchase invoice');
  assertWarehouse(req.user, inv.warehouseId);
  const supplier = await db.supplier.findUniqueOrThrow({ where: { id: inv.supplierId } });
  const { warehouseName } = await decorateOne(inv);
  const lines = (await decorate(inv.grn.lines)).filter((l) => D(l.acceptedQty).gt(0));
  await send(req, res, {
    title: 'PURCHASE BILL', number: inv.number,
    meta: [['No', inv.number], ["Supplier's invoice", inv.supplierInvoiceNo], ['Date', isoDate(inv.date)], ['Due', isoDate(inv.dueDate)], ['Received at', warehouseName]],
    party: supplierParty('Bought from', supplier),
    columns: [serial, { label: 'Item', width: 214 }, { label: 'Batch', width: 70 }, { label: 'Qty', width: 70, align: 'right' }, { label: 'Rate', width: 65, align: 'right' }, { label: 'Value', width: 80, align: 'right' }],
    rows: lines.map((l, i) => [String(i + 1), l.productName, l.batchNo ?? '', `${Number(l.acceptedQty)} ${l.unit}`, money(l.rate), money(D(l.acceptedQty).times(l.rate))]),
    totals: [['Taxable value', inv.taxable], ['CGST', inv.cgst], ['SGST', inv.sgst], ['IGST', inv.igst]], grand: inv.total,
    notes: [`Paid: Rs. ${money(inv.paid)}   Returned: Rs. ${money(inv.returned)}   Outstanding: Rs. ${money(inv.total.minus(inv.paid).minus(inv.returned))}`, "Our record of the supplier's bill; it is not the supplier's tax invoice."],
    signatures: ['Checked by', 'Authorised Signatory'],
  });
});

bills.get('/purchase-returns/:id/pdf', can('purchase.view'), async (req, res) => {
  const ret = await db.purchaseReturn.findUnique({ where: { id: idParam(req) }, include: { lines: true, invoice: true } });
  if (!ret) throw notFound('Purchase return');
  assertWarehouse(req.user, ret.warehouseId);
  const supplier = await db.supplier.findUniqueOrThrow({ where: { id: ret.supplierId } });
  const lines = await decorate(ret.lines);
  await send(req, res, {
    title: 'PURCHASE RETURN (DEBIT NOTE)', number: ret.number,
    meta: [['No', ret.number], ['Date', isoDate(ret.date)], ['Against', ret.invoice.number], ["Supplier's invoice", ret.invoice.supplierInvoiceNo]],
    party: supplierParty('Returned to', supplier),
    columns: [serial, { label: 'Item', width: 219 }, { label: 'Qty', width: 70, align: 'right' }, { label: 'Rate', width: 75, align: 'right' }, { label: 'GST %', width: 45, align: 'right' }, { label: 'Amount', width: 90, align: 'right' }],
    rows: lines.map((l, i) => [String(i + 1), l.productName, `${Number(l.qty)} ${l.unit}`, money(l.rate), String(Number(l.gstRate)), money(l.total)]),
    totals: [['Taxable value', ret.taxable], ['CGST', ret.cgst], ['SGST', ret.sgst], ['IGST', ret.igst]], grand: ret.total,
    notes: [`Reason: ${ret.reason}`], signatures: ['Received by supplier', 'Authorised Signatory'],
  });
});

bills.get('/deliveries/:id/pdf', can('delivery.view'), async (req, res) => {
  const d = await db.delivery.findUnique({ where: { id: idParam(req) }, include: { lines: true, invoice: { include: { lines: true, retailer: true } } } });
  if (!d) throw notFound('Delivery challan');
  // Delivery staff print what is assigned to them; everyone else is limited by warehouse.
  if (req.user.permissions.has('delivery.manage') || req.user.permissions.has('sales.view')) assertWarehouse(req.user, d.warehouseId);
  else if (d.assigneeId !== req.user.id) throw forbidden('This delivery is not assigned to you.');
  const warehouse = await db.warehouse.findUniqueOrThrow({ where: { id: d.warehouseId } });
  await send(req, res, {
    title: 'DELIVERY CHALLAN', number: d.number,
    meta: [['No', d.number], ['Date', isoDate(d.date)], ['Invoice', d.invoice.number], ['Vehicle', d.vehicleNo], ['Driver', d.driverName], ['Status', words(d.status)]],
    party: retailerParty('Deliver to', d.invoice.retailer),
    columns: [serial, { label: 'Item', width: 299 }, { label: 'HSN', width: 70 }, { label: 'Quantity', width: 130, align: 'right' }],
    rows: d.lines.map((l, i) => { const s = d.invoice.lines.find((x) => x.id === l.salesLineId)!; return [String(i + 1), s.description, s.hsn, `${Number(l.qty)} ${s.unit}`]; }),
    notes: [`Dispatched from: ${warehouse.name}, ${warehouse.address}`, d.notes ? `Notes: ${d.notes}` : ''],
    signatures: ['Dispatched by', 'Driver', "Receiver's signature and stamp"],
  });
});

bills.get('/transfers/:id/pdf', can('transfer.view'), async (req, res) => {
  const t = await db.stockTransfer.findUnique({ where: { id: idParam(req) }, include: { lines: true } });
  // Visible to users of either end, like the transfer screen.
  if (!t || (!req.user.allWarehouses && !req.user.warehouseIds.includes(t.fromId) && !req.user.warehouseIds.includes(t.toId))) throw notFound('Transfer');
  const [from, to] = await Promise.all([t.fromId, t.toId].map((id) => db.warehouse.findUniqueOrThrow({ where: { id } })));
  const lines = await decorate(t.lines);
  await send(req, res, {
    title: 'STOCK TRANSFER CHALLAN', number: t.number,
    meta: [['No', t.number], ['Date', isoDate(t.date)], ['Vehicle', t.vehicleNo], ['Status', words(t.status)]],
    party: { label: 'Transfer to', name: to.name, lines: [to.address, `From: ${from.name}, ${from.address}`] },
    columns: [serial, { label: 'Item', width: 369 }, { label: 'Quantity', width: 130, align: 'right' }],
    rows: lines.map((l, i) => [String(i + 1), l.productName, `${Number(l.qty)} ${l.unit}`]),
    notes: ['Movement of own goods between warehouses. Not a sale.', t.notes ? `Notes: ${t.notes}` : ''], signatures: ['Dispatched by', 'Driver', 'Received by'],
  });
});

bills.get('/payments/:id/pdf', can('payment.view'), async (req, res) => {
  const p = await db.payment.findUnique({ where: { id: idParam(req) }, include: { allocations: { include: { salesInvoice: true, purchaseInvoice: true } } } });
  if (!p) throw notFound('Payment');
  if (!req.user.allWarehouses && p.createdById !== req.user.id && !(p.warehouseId && req.user.warehouseIds.includes(p.warehouseId))) throw forbidden('You do not have access to this payment.');
  const received = p.direction === 'IN';
  const party = received
    ? retailerParty('Received from', await db.retailer.findUniqueOrThrow({ where: { id: p.retailerId! } }))
    : supplierParty('Paid to', await db.supplier.findUniqueOrThrow({ where: { id: p.supplierId! } }));
  const against = p.allocations.filter((a) => !a.amount.isZero());
  await send(req, res, {
    title: `${received ? 'PAYMENT RECEIPT' : 'PAYMENT VOUCHER'}${p.reversedAt ? ' (REVERSED)' : ''}`, number: p.number,
    meta: [['No', p.number], ['Date', isoDate(p.date)], ['Method', words(p.method)], ['Reference', p.reference]],
    party,
    columns: [serial, { label: 'Against invoice', width: 369 }, { label: 'Amount', width: 130, align: 'right' }],
    rows: against.map((a, i) => [String(i + 1), a.salesInvoice?.number ?? a.purchaseInvoice?.number ?? '', money(a.amount)]),
    totals: [['Held as advance', p.unallocated]], grand: p.amount,
    notes: [p.reversedAt ? 'This payment was reversed and does not settle any invoice.' : '', p.notes ? `Notes: ${p.notes}` : ''],
    signatures: [received ? 'Paid by' : 'Received by', 'Authorised Signatory'],
  });
});
