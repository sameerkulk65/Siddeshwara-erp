// Fills an EMPTY development database with sample business data. Every record is created through the API,
// so stock, invoices and ledgers are consistent. All names, GSTINs and phone numbers are made up.
import type { AddressInfo } from 'node:net';
import { createApp } from './app.js';
import { db } from './db.js';
import { signToken } from './lib/auth.js';
import { addDays, isoDate, today } from './lib/common.js';
import { gstinCheckDigit } from './lib/gst.js';

if (process.env.NODE_ENV === 'production') throw new Error('Demo data is for development only.');
if ((await db.product.count()) || (await db.warehouse.count())) {
  console.log('The database already has products or warehouses, so nothing was added.');
  await db.$disconnect();
  process.exit(0);
}
const admin = await db.user.findFirst({ where: { role: 'SUPER_ADMIN', active: true } });
if (!admin) throw new Error('Run "npm run db:seed" first.');

const server = createApp().listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
const headers = { Authorization: `Bearer ${signToken(admin)}`, 'Content-Type': 'application/json' };
async function call(method: string, path: string, body?: unknown): Promise<any> {
  const res = await fetch(base + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const data: any = await res.json();
  if (!res.ok) throw new Error(`${method} ${path}: ${data.error}`);
  return data;
}
const post = (path: string, body: unknown = {}) => call('POST', path, body);

// A fixed sequence, so every run produces the same business.
let state = 42;
const rand = (min: number, max: number) => { state = (state * 16807) % 2147483647; return min + (state % (max - min + 1)); };
const now = today();
const ago = (days: number) => isoDate(addDays(now, -days));
const ahead = (days: number) => isoDate(addDays(now, days));
const gstin = (stateCode: string, n: number) => { const first = `${stateCode}DEMOS${String(n).padStart(4, '0')}D1Z`; return first + gstinCheckDigit(first); };

const settings = await call('GET', '/admin/settings');
// GSTIN and phone stay blank: made-up numbers must not appear on invoices under the real business name.
if (!settings.company.address)
  await call('PUT', '/admin/settings', { company: { ...settings.company, address: 'APMC Yard, Bijapur 586101', city: 'Bijapur' } });

console.log('Warehouses, suppliers, retailers and products...');
const warehouses: number[] = [];
for (const [code, name, address, city, managerName] of [
  ['BJP', 'Bijapur Main Godown', 'APMC Yard, Bijapur 586101', 'Bijapur', 'Suresh Gowda'],
  ['BGK', 'Bagalkot Warehouse', 'Industrial Area, Navanagar, Bagalkot 587103', 'Bagalkot', 'Anita Rao'],
  ['BLG', 'Beelagi Depot', 'Market Road, Beelagi 587116', 'Beelagi', 'Imran Pasha'],
]) warehouses.push((await post('/warehouses', { code, name, address, city, managerName, stateCode: '29' })).id);

// XX series numbers are placeholders, so they are never mistaken for real registrations.
const fleet: [string, string, number, number, string | null][] = [
  ['KA28XX0001', 'LORRY', 10000, 0, 'Sample driver 1'], ['KA28XX0002', 'LORRY', 7000, 0, 'Sample driver 2'], ['KA28XX0003', 'TEMPO', 2500, 0, null],
  ['KA29XX0004', 'MINI_TRUCK', 1500, 1, 'Sample driver 3'], ['KA29XX0005', 'THREE_WHEELER', 500, 1, null],
  ['KA29XX0006', 'LORRY', 7000, 2, 'Sample driver 4'], ['KA29XX0007', 'PICKUP', 1200, 2, null],
];
for (const [number, type, capacityKg, at, driverName] of fleet)
  await post('/vehicles', { number, type, capacityKg, warehouseId: warehouses[at], driverName, make: 'Sample vehicle' });

const suppliers: number[] = [];
for (const [i, [name, stateCode, city, paymentTermDays]] of ([
  ['Cauvery Rice and Flour Mills', '29', 'Mandya', 30], ['Deccan Edible Oils', '29', 'Bengaluru', 21], ['Coromandel Foods', '33', 'Chennai', 30],
  ['Sahyadri Spices and Dry Fruits', '29', 'Hubballi', 15], ['Metro FMCG Distributors', '29', 'Bengaluru', 30],
] as const).entries())
  suppliers.push((await post('/suppliers', { name, stateCode, city, paymentTermDays, gstin: gstin(stateCode, 100 + i), phone: `90000001${String(i).padStart(2, '0')}`, address: `Industrial Area, ${city}` })).id);

const retailers: number[] = [];
for (const [i, [shopName, ownerName, city, stateCode, creditDays]] of ([
  ['Sri Ganesh Provision Stores', 'Ravi Kumar', 'Bengaluru', '29', 15], ['Lakshmi Super Mart', 'Lakshmi Devi', 'Bengaluru', '29', 21],
  ['New Bharat Kirana', 'Mahesh Jain', 'Bengaluru', '29', 7], ['Al Noor General Store', 'Salim Ahmed', 'Mysuru', '29', 15],
  ['Annapoorna Traders', 'Shivanna', 'Tumakuru', '29', 30], ['Fresh Basket', 'Priya Nair', 'Bengaluru', '29', 15],
  ['Hosur Daily Needs', 'Murugan', 'Hosur', '33', 15], ['Vinayaka Stores', 'Nagaraj', 'Mandya', '29', 15],
  ['City Corner Mart', 'Joseph Dsouza', 'Bengaluru', '29', 7], ['Maruthi Provisions', 'Kiran Shetty', 'Mysuru', '29', 21],
] as const).entries())
  retailers.push((await post('/retailers', { shopName, ownerName, city, stateCode, creditDays, creditLimit: 150000 + 50000 * (i % 4), gstin: i % 3 === 2 ? null : gstin(stateCode, 200 + i), phone: `90000002${String(i).padStart(2, '0')}`, address: `Main Road, ${city}` })).id);

// sku, name, category, brand, hsn, gst, base unit, buy, sell, minimum, pack, pack size, supplier, shelf life in days (0 = none)
const catalogue = [
  ['RICE-SM', 'Sona Masoori Rice', 'Rice', 'Cauvery Gold', '1006', 5, 'KG', 48, 55, 500, 'BAG', 25, 0, 0],
  ['RICE-BS', 'Basmati Rice', 'Rice', 'Cauvery Gold', '1006', 5, 'KG', 82, 96, 200, 'BAG', 25, 0, 0],
  ['ATTA-WH', 'Whole Wheat Atta', 'Flour', 'Cauvery Gold', '1101', 5, 'KG', 34, 40, 300, 'BAG', 50, 0, 180],
  ['DAL-TOOR', 'Toor Dal', 'Pulses', null, '0713', 5, 'KG', 118, 132, 200, 'BAG', 50, 0, 0],
  ['DAL-URAD', 'Urad Dal', 'Pulses', null, '0713', 5, 'KG', 108, 122, 150, 'BAG', 50, 0, 0],
  ['OIL-SUN', 'Sunflower Oil 1L', 'Edible Oils', 'Deccan Pure', '1512', 5, 'PKT', 128, 142, 240, 'CTN', 12, 1, 270],
  ['OIL-GN', 'Groundnut Oil 1L', 'Edible Oils', 'Deccan Pure', '1508', 5, 'BTL', 168, 188, 96, 'CTN', 12, 1, 270],
  ['GHEE-500', 'Cow Ghee 500ml', 'Ghee', 'Nandana', '0405', 5, 'BTL', 285, 320, 60, 'CTN', 24, 1, 240],
  ['SUGAR', 'Sugar M30', 'Sugar and Salt', null, '1701', 5, 'KG', 39, 44, 500, 'BAG', 50, 2, 0],
  ['SALT-1K', 'Iodised Salt 1kg', 'Sugar and Salt', 'SeaWhite', '2501', 0, 'PKT', 18, 23, 200, 'BAG', 25, 2, 0],
  ['CHILLI', 'Byadgi Chilli Powder 500g', 'Spices', 'Sahyadri', '0904', 5, 'PKT', 165, 195, 80, 'BOX', 20, 3, 300],
  ['TURMERIC', 'Turmeric Powder 200g', 'Spices', 'Sahyadri', '0910', 5, 'PKT', 48, 60, 100, 'BOX', 40, 3, 300],
  ['CASHEW', 'Cashew W320', 'Dry Fruits', 'Sahyadri', '0801', 5, 'KG', 760, 860, 40, 'TIN', 10, 3, 180],
  ['ALMOND', 'Almonds', 'Dry Fruits', 'Sahyadri', '0802', 5, 'KG', 690, 790, 30, 'BOX', 10, 3, 180],
  ['BISC-MR', 'Marie Biscuits 250g', 'Snacks', 'Crispo', '1905', 5, 'PKT', 27, 33, 300, 'CTN', 48, 4, 150],
  ['NAMKEEN', 'Mixture Namkeen 400g', 'Snacks', 'Crispo', '2106', 5, 'PKT', 78, 95, 120, 'CTN', 30, 4, 90],
  ['COLA-750', 'Cola 750ml', 'Beverages', 'Fizzy', '2202', 40, 'BTL', 27, 33, 240, 'CTN', 24, 4, 120],
  ['JUICE-1L', 'Mango Drink 1L', 'Beverages', 'Fizzy', '2202', 5, 'BTL', 72, 88, 96, 'CTN', 12, 4, 180],
  ['DETER-1K', 'Detergent Powder 1kg', 'Household', 'Sparkle', '3402', 18, 'PKT', 92, 110, 100, 'CTN', 20, 4, 0],
  ['SOAP-100', 'Bath Soap 100g', 'Household', 'Sparkle', '3401', 5, 'PCS', 27, 34, 300, 'BOX', 72, 4, 0],
] as const;
type Item = { id: number; pack: string; size: number; buy: number; supplier: number; shelf: number };
const items: Item[] = [];
for (const [i, [sku, name, category, brand, hsn, gstRate, baseUnit, buy, sell, minStock, pack, size, supplier, shelf]] of catalogue.entries()) {
  const p = await post('/products', { sku, name, category, brand, hsn, gstRate, baseUnit, purchasePrice: buy, sellingPrice: sell, minStock, barcode: `89000000${String(i + 1).padStart(5, '0')}`, trackExpiry: shelf > 0, trackBatch: shelf > 0, units: [{ unit: pack, factor: size }] });
  items.push({ id: p.id, pack, size, buy, supplier, shelf });
}
await call('PUT', `/retailers/${retailers[1]}/prices/${items[0].id}`, { price: 53 });
await call('PUT', `/retailers/${retailers[4]}/prices/${items[5].id}`, { price: 138 });

const account = async (code: string) => (await db.account.findUniqueOrThrow({ where: { code } })).id;
await post('/accounting/journals', { date: ago(185), narration: 'Capital introduced by the owner', lines: [{ accountId: await account('1010'), debit: 3000000 }, { accountId: await account('3000'), credit: 3000000 }] });

/** Purchase order, approval, receipt and supplier invoice. */
async function buy(supplier: number, warehouse: number, daysAgo: number, wanted: { item: Item; packs: number }[], expiry?: number) {
  const date = ago(daysAgo);
  const po = await post('/purchase-orders', { supplierId: suppliers[supplier], warehouseId: warehouse, date, lines: wanted.map((w) => ({ productId: w.item.id, unit: w.item.pack, qty: w.packs, rate: w.item.buy * w.item.size })) });
  await post(`/purchase-orders/${po.id}/approve`);
  const full = await call('GET', `/purchase-orders/${po.id}`);
  const grn = await post('/grns', { poId: po.id, date, supplierChallanNo: `CH-${po.id}`, lines: full.lines.map((l: any) => {
    const item = items.find((x) => x.id === l.productId)!;
    return { poLineId: l.id, receivedQty: Number(l.qty), rejectedQty: 0, ...(item.shelf ? { batchNo: `B${date.slice(2, 7).replace('-', '')}-${item.id}`, expiryDate: ahead(expiry ?? Math.max(item.shelf - daysAgo, 60 + item.shelf / 3 | 0)) } : {}) };
  }) });
  return post('/purchase-invoices', { grnId: grn.id, supplierInvoiceNo: `SUP-${1000 + po.id}`, date });
}

console.log('Six months of purchases, sales and payments...');
// Opening purchases: every product into every warehouse.
for (const [w, warehouse] of warehouses.entries())
  for (let s = 0; s < suppliers.length; s++)
    await buy(s, warehouse, 180 - w, items.filter((i) => i.supplier === s).map((item) => ({ item, packs: w === 0 ? 14 : 7 })), undefined);

const invoices: { id: number; total: number; retailer: number; daysAgo: number; warehouse: number }[] = [];
async function sell(daysAgo: number, cash = false) {
  const r = rand(0, retailers.length - 1), warehouse = warehouses[rand(0, 9) < 6 ? 0 : rand(1, 2)];
  const chosen = new Map<number, Item>();
  for (let n = rand(2, 4); chosen.size < n; ) { const item = items[rand(0, items.length - 1)]; chosen.set(item.id, item); }
  const lines = [];
  for (const item of chosen.values()) {
    const held = await db.stockBatch.aggregate({ where: { productId: item.id, warehouseId: warehouse, damaged: false, OR: [{ expiryDate: null }, { expiryDate: { gte: now } }] }, _sum: { qty: true } });
    const qty = Math.min(rand(1, item.buy * item.size > 4000 ? 2 : 4), Math.floor(Number(held._sum.qty ?? 0) / item.size));
    if (qty > 0) lines.push({ productId: item.id, unit: item.pack, qty, discountPct: rand(0, 5) === 0 ? 2 : 0 });
  }
  if (!lines.length) return;
  const inv = await post('/sales', { retailerId: retailers[r], warehouseId: warehouse, date: ago(daysAgo), paymentType: cash ? 'CASH' : 'CREDIT', overrideCredit: true, lines, ...(cash ? { payment: { method: 'CASH' } } : {}) });
  invoices.push({ id: inv.id, total: Number(inv.total), retailer: r, daysAgo, warehouse });
  return inv;
}
for (let day = 172; day >= 1; day -= 2) {
  await sell(day, rand(0, 5) === 0);
  if (rand(0, 2) === 0) await sell(day, rand(0, 3) === 0);
  // Monthly replenishment of the main godown.
  if (day % 30 === 0) for (let s = 0; s < suppliers.length; s++) await buy(s, warehouses[0], day, items.filter((i) => i.supplier === s).map((item) => ({ item, packs: rand(1, 4) })));
}
for (let i = 0; i < 4; i++) await sell(0, i === 0);

// Receipts: old invoices mostly settled, recent ones partly, so ageing has every bucket.
for (const inv of invoices) {
  const row = await db.salesInvoice.findUniqueOrThrow({ where: { id: inv.id } });
  if (row.paid.gte(row.total) || inv.daysAgo < 5) continue;
  const roll = rand(1, 10);
  if (roll > (inv.daysAgo > 45 ? 9 : 6)) continue;
  const amount = roll === 1 || inv.daysAgo < 20 ? Math.round(inv.total / 2) : inv.total;
  const method = (['CASH', 'UPI', 'NEFT', 'CHEQUE'] as const)[rand(0, 3)];
  await post('/payments', { direction: 'IN', partyId: retailers[inv.retailer], date: ago(Math.max(0, inv.daysAgo - rand(3, 14))), method, amount, reference: method === 'CASH' ? undefined : `REF${100000 + inv.id}`, warehouseId: inv.warehouse, allocations: [{ invoiceId: inv.id, amount }] });
}
// Supplier payments for bills older than a month.
for (const bill of await db.purchaseInvoice.findMany({ where: { date: { lt: addDays(now, -30) } }, orderBy: { date: 'asc' } }))
  await post('/payments', { direction: 'OUT', partyId: bill.supplierId, date: isoDate(addDays(bill.date, 25)), method: 'NEFT', reference: `NEFT${bill.id}`, amount: Number(bill.total), warehouseId: bill.warehouseId, allocations: [{ invoiceId: bill.id, amount: Number(bill.total) }] });

console.log('Returns, transfers, deliveries and expenses...');
// Bought after the sales above, otherwise earliest-expiry-first would already have sold it.
await buy(4, warehouses[0], 3, [{ item: items[15], packs: 3 }], 12);
await buy(1, warehouses[1], 2, [{ item: items[7], packs: 2 }], 25);
for (const inv of invoices.filter((i) => i.daysAgo > 5).slice(-12).filter((_, i) => i % 4 === 0)) {
  const detail = await call('GET', `/sales/${inv.id}`);
  await post('/credit-notes', { invoiceId: inv.id, date: ago(inv.daysAgo - 2), reason: 'Damaged in transit', lines: [{ salesLineId: detail.lines[0].id, qty: 1, restock: 'DAMAGED' }] });
}
// Return one pack from the latest bill whose goods are still on the shelf.
for (const bill of await db.purchaseInvoice.findMany({ orderBy: { id: 'desc' }, include: { grn: { include: { lines: true } } } })) {
  const line = bill.grn.lines[0];
  const batch = await db.stockBatch.findUnique({ where: { id: line.batchId! } });
  if (!batch?.qty.gte(line.factor)) continue;
  await post('/purchase-returns', { invoiceId: bill.id, reason: 'Packaging defect', lines: [{ grnLineId: line.id, qty: 1 }] });
  break;
}

// One transfer in each stage: received, in transit, approved and requested.
// Restock the main godown with the goods about to be moved, which the sales above may have used up.
for (const s of [0, 2, 3]) await buy(s, warehouses[0], 1, [0, 1, 2, 3, 8, 9, 10, 11].map((i) => items[i]).filter((i) => i.supplier === s).map((item) => ({ item, packs: 4 })));
for (const [i, stage] of ['receive', 'dispatch', 'approve', 'request'].entries()) {
  const t = await post('/transfers', { fromId: warehouses[0], toId: warehouses[1 + (i % 2)], notes: 'Stock replenishment', lines: [{ productId: items[i].id, unit: items[i].pack, qty: 3 }, { productId: items[8 + i].id, unit: items[8 + i].pack, qty: 2 }] });
  if (stage === 'request') continue;
  await post(`/transfers/${t.id}/approve`);
  if (stage === 'approve') continue;
  await post(`/transfers/${t.id}/dispatch`, { vehicleNo: `KA04AB${2000 + i}` });
  if (stage === 'receive') await post(`/transfers/${t.id}/receive`);
}
for (const [i, inv] of invoices.slice(-8).entries()) {
  const lines = await call('GET', `/deliveries/deliverable/${inv.id}`);
  const open = lines.filter((l: any) => Number(l.pending) > 0);
  if (!open.length) continue;
  const dc = await post('/deliveries', { invoiceId: inv.id, date: ago(inv.daysAgo), lines: open.map((l: any) => ({ salesLineId: l.salesLineId, qty: Number(l.pending) })) });
  const steps = [5, 5, 4, 3, 2, 1, 0, 0][i];
  for (let s = 0; s < Math.min(steps, 4); s++) await post(`/deliveries/${dc.id}/advance`, { action: 'next', assigneeId: admin.id, vehicleNo: `KA02CD${3000 + i}`, driverName: 'Manjunath' });
  if (steps === 5) await post(`/deliveries/${dc.id}/advance`, { action: 'deliver' });
}

// A shortfall on one product so the low-stock list is not empty.
for (const warehouse of warehouses) {
  const held = await db.stockBatch.aggregate({ where: { productId: items[13].id, warehouseId: warehouse, damaged: false }, _sum: { qty: true } });
  const excess = Number(held._sum.qty ?? 0) - 8;
  if (excess > 0) await post('/inventory/adjustments', { type: 'OUT', warehouseId: warehouse, productId: items[13].id, unit: 'KG', qty: excess, reason: 'Stock count correction (demo)' });
}

const cash = await account('1000'), bank = await account('1010');
// Cash for day-to-day expenses.
await post('/accounting/journals', { date: ago(180), narration: 'Cash withdrawn from bank', lines: [{ accountId: cash, debit: 200000 }, { accountId: bank, credit: 200000 }] });
for (let day = 150; day >= 0; day -= 30) {
  await post('/accounting/expenses', { date: ago(day), accountId: await account('6000'), paidFromId: bank, amount: 45000, warehouseId: warehouses[0], vendor: 'APMC Yard landlord' });
  await post('/accounting/expenses', { date: ago(day), accountId: await account('6010'), paidFromId: bank, amount: 86000, vendor: 'Staff salaries' });
  await post('/accounting/expenses', { date: ago(day), accountId: await account('6020'), paidFromId: cash, amount: rand(6, 14) * 1000, warehouseId: warehouses[rand(0, 2)], vendor: 'Local transport' });
}

const count = { products: await db.product.count(), retailers: await db.retailer.count(), salesInvoices: await db.salesInvoice.count(), purchaseInvoices: await db.purchaseInvoice.count(), payments: await db.payment.count(), creditNotes: await db.creditNote.count(), deliveries: await db.delivery.count(), transfers: await db.stockTransfer.count() };
console.table(count);
// Audit rows are written after each response; let the last ones finish.
await new Promise((r) => setTimeout(r, 500));
server.close();
server.closeAllConnections();
await db.$disconnect();
