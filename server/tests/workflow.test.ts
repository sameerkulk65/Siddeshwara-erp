// The business scenarios from the requirement, run against a real PostgreSQL database through the HTTP API.
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { db } from '../src/db.js';
import { seed } from '../src/seed.js';

const app = createApp();
let admin: string;
const ids: Record<string, any> = {};
const as = (token: string) => ({
  get: (url: string) => request(app).get(`/api${url}`).set('Authorization', `Bearer ${token}`),
  post: (url: string, body?: object) => request(app).post(`/api${url}`).set('Authorization', `Bearer ${token}`).send(body),
  put: (url: string, body: object) => request(app).put(`/api${url}`).set('Authorization', `Bearer ${token}`).send(body),
});
const ok = async (r: request.Test, status?: number) => {
  const res = await r;
  if (status ? res.status !== status : res.status >= 300) throw new Error(`${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
};
const login = async (email: string, password: string) => (await ok(request(app).post('/api/auth/login').send({ email, password }))).token as string;
const stock = async (warehouseId: number, productId = ids.rice) =>
  Number((await db.stockBatch.aggregate({ where: { warehouseId, productId, damaged: false }, _sum: { qty: true } }))._sum.qty ?? 0);
const gl = async (code: string) => {
  const s = await db.journalLine.aggregate({ where: { account: { code } }, _sum: { debit: true, credit: true } });
  return Math.round((Number(s._sum.debit ?? 0) - Number(s._sum.credit ?? 0)) * 100) / 100;
};
/** Subledgers must agree with the general ledger after every step. */
async function reconciled() {
  const batches = await db.stockBatch.findMany();
  const inventory = batches.reduce((a, b) => a + Math.round(Number(b.qty) * Number(b.unitCost) * 100) / 100, 0);
  expect(await gl('1200')).toBeCloseTo(inventory, 1);
  const inv = await db.salesInvoice.aggregate({ _sum: { total: true, paid: true, credited: true } });
  expect(await gl('1100')).toBeCloseTo(Number(inv._sum.total ?? 0) - Number(inv._sum.paid ?? 0) - Number(inv._sum.credited ?? 0), 2);
  const pinv = await db.purchaseInvoice.aggregate({ _sum: { total: true, paid: true, returned: true } });
  expect(-(await gl('2000'))).toBeCloseTo(Number(pinv._sum.total ?? 0) - Number(pinv._sum.paid ?? 0) - Number(pinv._sum.returned ?? 0), 2);
  const all = await db.journalLine.aggregate({ _sum: { debit: true, credit: true } });
  expect(Number(all._sum.debit ?? 0)).toBeCloseTo(Number(all._sum.credit ?? 0), 2);
}

beforeAll(async () => {
  await seed('root@test.local', 'Root-pass-1');
  admin = await login('root@test.local', 'Root-pass-1');
  const a = as(admin);
  const wh = (code: string) => a.post('/warehouses', { code, name: `Warehouse ${code}`, address: 'Industrial Area, Bengaluru 560001', stateCode: '29' });
  ids.a = (await ok(wh('A'), 201)).id;
  ids.b = (await ok(wh('B'), 201)).id;
  ids.supplier = (await ok(a.post('/suppliers', { name: 'Rice Mills', stateCode: '29', phone: '9876543210', address: 'Mandya' }), 201)).id;
  ids.retailer = (await ok(a.post('/retailers', { shopName: 'Sri Stores', ownerName: 'Ravi', stateCode: '29', phone: '9876500000', address: 'Jayanagar, Bengaluru 560041', creditLimit: 100000, creditDays: 15 }), 201)).id;
  ids.rice = (await ok(a.post('/products', { sku: 'rice25', name: 'Sona Masoori Rice 25kg', category: 'Rice', hsn: '1006', gstRate: 0, baseUnit: 'KG', purchasePrice: 40, sellingPrice: 50, minStock: 100, units: [{ unit: 'BAG', factor: 25 }] }), 201)).id;
  ids.oil = (await ok(a.post('/products', { sku: 'oil1', name: 'Sunflower Oil 1L', category: 'Oils', hsn: '1512', gstRate: 5, baseUnit: 'BTL', purchasePrice: 100, sellingPrice: 2000, trackBatch: true, trackExpiry: true, units: [{ unit: 'CTN', factor: 12 }] }), 201)).id;
});
afterAll(() => db.$disconnect());

describe('purchase to stock', () => {
  it('1. receives 100 bags of rice into Warehouse A, partially then fully', async () => {
    const a = as(admin);
    const po = await ok(a.post('/purchase-orders', { supplierId: ids.supplier, warehouseId: ids.a, lines: [{ productId: ids.rice, unit: 'BAG', qty: 100, rate: 1000 }] }), 201);
    const line = (await ok(a.get(`/purchase-orders/${po.id}`))).lines[0];
    const early = await a.post('/grns', { poId: po.id, lines: [{ poLineId: line.id, receivedQty: 10 }] });
    expect(early.status).toBe(409);
    await ok(a.post(`/purchase-orders/${po.id}/approve`));
    const g1 = await ok(a.post('/grns', { poId: po.id, lines: [{ poLineId: line.id, receivedQty: 62, rejectedQty: 2, rejectReason: 'Torn bags' }] }), 201);
    expect((await ok(a.get(`/purchase-orders/${po.id}`))).status).toBe('PARTIALLY_RECEIVED');
    const over = await a.post('/grns', { poId: po.id, lines: [{ poLineId: line.id, receivedQty: 41 }] });
    expect(over.status).toBe(400);
    const g2 = await ok(a.post('/grns', { poId: po.id, lines: [{ poLineId: line.id, receivedQty: 40 }] }), 201);
    expect((await ok(a.get(`/purchase-orders/${po.id}`))).status).toBe('RECEIVED');
    expect(await stock(ids.a)).toBe(2500);
    ids.pinv = (await ok(a.post('/purchase-invoices', { grnId: g1.id, supplierInvoiceNo: 'RM-1' }), 201)).id;
    await ok(a.post('/purchase-invoices', { grnId: g2.id, supplierInvoiceNo: 'RM-2' }), 201);
    expect((await a.post('/purchase-invoices', { grnId: g2.id, supplierInvoiceNo: 'RM-3' })).status).toBe(409);
    expect(await gl('2000')).toBe(-100000);
    await reconciled();
  });
});

describe('sales, transfers and money', () => {
  it('2 and 5. sells 20 bags and issues a GST invoice', async () => {
    const a = as(admin);
    const sale = await ok(a.post('/sales', { retailerId: ids.retailer, warehouseId: ids.a, paymentType: 'CREDIT', lines: [{ productId: ids.rice, unit: 'BAG', qty: 20, rate: 1200 }] }), 201);
    ids.riceSale = sale.id;
    expect(sale.number).toMatch(/^INV\/\d\d-\d\d\/00001$/);
    expect(Number(sale.total)).toBe(24000);
    expect(await stock(ids.a)).toBe(2000);
    const pdf = await a.get(`/sales/${sale.id}/pdf`);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    await reconciled();
  });

  it('3 and 4. transfers 30 bags from A to B through approval and transit', async () => {
    const a = as(admin);
    const tr = await ok(a.post('/transfers', { fromId: ids.a, toId: ids.b, lines: [{ productId: ids.rice, unit: 'BAG', qty: 30 }] }), 201);
    expect((await a.post(`/transfers/${tr.id}/dispatch`)).status).toBe(409);
    await ok(a.post(`/transfers/${tr.id}/approve`));
    await ok(a.post(`/transfers/${tr.id}/dispatch`, { vehicleNo: 'KA01AB1234' }));
    expect([await stock(ids.a), await stock(ids.b)]).toEqual([1250, 0]);
    expect(await gl('1210')).toBe(30000);
    await ok(a.post(`/transfers/${tr.id}/receive`));
    expect([await stock(ids.a), await stock(ids.b)]).toEqual([1250, 750]);
    expect(await gl('1210')).toBe(0);
    await reconciled();
  });

  it('refuses to oversell and leaves no partial records', async () => {
    const before = await db.salesInvoice.count();
    const res = await as(admin).post('/sales', { retailerId: ids.retailer, warehouseId: ids.b, paymentType: 'CREDIT', lines: [{ productId: ids.rice, unit: 'BAG', qty: 31 }] });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/Insufficient stock/);
    expect(await db.salesInvoice.count()).toBe(before);
    expect(await stock(ids.b)).toBe(750);
  });

  it('6 and 7. part-pays a 50,000 invoice leaving 30,000', async () => {
    const a = as(admin);
    await ok(a.post('/inventory/adjustments', { type: 'OPENING', warehouseId: ids.a, productId: ids.oil, unit: 'CTN', qty: 10, unitCost: 1200, batchNo: 'LATE', expiryDate: '2029-12-31', reason: 'Opening stock' }), 201);
    await ok(a.post('/inventory/adjustments', { type: 'OPENING', warehouseId: ids.a, productId: ids.oil, unit: 'CTN', qty: 2, unitCost: 1200, batchNo: 'SOON', expiryDate: '2028-01-31', reason: 'Opening stock' }), 201);
    const sale = await ok(a.post('/sales', { retailerId: ids.retailer, warehouseId: ids.a, paymentType: 'CREDIT', priceInclusive: true, lines: [{ productId: ids.oil, unit: 'BTL', qty: 25, rate: 2000 }] }), 201);
    ids.oilSale = sale.id;
    expect(Number(sale.total)).toBe(50000);
    expect(Number(sale.cgst)).toBe(Number(sale.sgst));
    // FEFO: the batch expiring first is emptied before the newer one.
    const batches = await db.stockBatch.findMany({ where: { productId: ids.oil }, orderBy: { batchNo: 'asc' } });
    expect(batches.map((b) => [b.batchNo, Number(b.qty)])).toEqual([['LATE', 119], ['SOON', 0]]);
    await ok(a.post('/payments', { direction: 'IN', partyId: ids.retailer, method: 'UPI', reference: 'UPI123', amount: 20000, allocations: [{ invoiceId: sale.id, amount: 20000 }] }), 201);
    const view = await ok(a.get(`/sales/${sale.id}`));
    expect(Number(view.balance)).toBe(30000);
    await reconciled();
  });

  it('enforces the credit limit', async () => {
    const res = await as(admin).post('/sales', { retailerId: ids.retailer, warehouseId: ids.a, paymentType: 'CREDIT', lines: [{ productId: ids.rice, unit: 'BAG', qty: 50, rate: 1200 }] });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/Credit limit/);
  });

  it('8 and 9. processes a sales return and keeps stock and books in step', async () => {
    const a = as(admin);
    const line = (await ok(a.get(`/sales/${ids.riceSale}`))).lines[0];
    const note = await ok(a.post('/credit-notes', { invoiceId: ids.riceSale, reason: 'Excess supply', lines: [{ salesLineId: line.id, qty: 5, restock: 'GOOD' }] }), 201);
    expect(Number(note.total)).toBe(6000);
    expect(await stock(ids.a)).toBe(1375);
    expect(await gl('4010')).toBe(6000);
    expect((await a.post('/credit-notes', { invoiceId: ids.riceSale, reason: 'Too many', lines: [{ salesLineId: line.id, qty: 16, restock: 'GOOD' }] })).status).toBe(400);
    await reconciled();
  });

  it('will not let a full return exceed what is left after a rate credit', async () => {
    const a = as(admin);
    const sale = await ok(a.post('/sales', { retailerId: ids.retailer, warehouseId: ids.b, paymentType: 'CREDIT', lines: [{ productId: ids.rice, unit: 'BAG', qty: 1, rate: 1000 }] }), 201);
    await ok(a.post('/credit-notes', { invoiceId: sale.id, reason: 'Rate difference', amount: 100, gstRate: 0 }), 201);
    const line = (await ok(a.get(`/sales/${sale.id}`))).lines[0];
    const res = await a.post('/credit-notes', { invoiceId: sale.id, reason: 'Return all', lines: [{ salesLineId: line.id, qty: 1, restock: 'GOOD' }] });
    expect(res.status).toBe(400);
    expect(await stock(ids.b)).toBe(725);
    await ok(a.post('/credit-notes', { invoiceId: sale.id, reason: 'Cancel balance', amount: 900, gstRate: 0 }), 201);
    await reconciled();
  });

  it('turns money paid on returned goods into an advance, and can reverse a bounced cheque', async () => {
    const a = as(admin);
    const line = (await ok(a.get(`/sales/${ids.oilSale}`))).lines[0];
    const note = await ok(a.post('/credit-notes', { invoiceId: ids.oilSale, reason: 'All returned damaged', lines: [{ salesLineId: line.id, qty: 25, restock: 'DAMAGED' }] }), 201);
    expect(Number(note.total)).toBe(50000);
    expect(Number(note.toAdvance)).toBe(20000);
    expect(await gl('2200')).toBe(-20000);
    await reconciled();
    const cheque = await ok(a.post('/payments', { direction: 'IN', partyId: ids.retailer, method: 'CHEQUE', reference: '000123', amount: 5000, autoAllocate: true }), 201);
    await ok(a.post(`/payments/${cheque.id}/reverse`, { reason: 'Cheque bounced' }));
    await reconciled();
  });

  it('records a supplier payment and a purchase return', async () => {
    const a = as(admin);
    await ok(a.post('/payments', { direction: 'OUT', partyId: ids.supplier, method: 'NEFT', reference: 'N1', amount: 60000, allocations: [{ invoiceId: ids.pinv, amount: 60000 }] }), 201);
    const inv = await ok(a.get(`/purchase-invoices/${ids.pinv}`));
    await ok(a.post('/purchase-returns', { invoiceId: ids.pinv, reason: 'Quality issue', lines: [{ grnLineId: inv.lines[0].id, qty: 4 }] }), 201);
    expect(await gl('1110')).toBe(4000);
    await reconciled();
  });

  it('handles delivery with a partial drop', async () => {
    const a = as(admin);
    const line = (await ok(a.get(`/deliveries/deliverable/${ids.riceSale}`)))[0];
    expect(Number(line.pending)).toBe(15);
    const dc = await ok(a.post('/deliveries', { invoiceId: ids.riceSale, lines: [{ salesLineId: line.salesLineId, qty: 15 }] }), 201);
    await ok(a.post(`/deliveries/${dc.id}/advance`, { action: 'next' }));
    await ok(a.post(`/deliveries/${dc.id}/advance`, { action: 'next' }));
    const driver = await ok(a.post('/admin/users', { name: 'Driver', email: 'driver@test.local', role: 'DELIVERY_EXECUTIVE', password: 'Driver-pass-1' }), 201);
    await ok(a.post(`/deliveries/${dc.id}/advance`, { action: 'next', assigneeId: driver.id, vehicleNo: 'KA05X1' }));
    const d = as(await login('driver@test.local', 'Driver-pass-1'));
    await ok(d.post(`/deliveries/${dc.id}/advance`, { action: 'next' }));
    const mine = (await ok(d.get('/deliveries'))).rows[0];
    const done = await ok(d.post(`/deliveries/${dc.id}/advance`, { action: 'deliver', delivered: [{ lineId: mine.lines[0].id, qty: 10 }] }));
    expect(done.status).toBe('PARTIALLY_DELIVERED');
    expect(Number((await ok(a.get(`/deliveries/deliverable/${ids.riceSale}`)))[0].pending)).toBe(5);
  });
});

describe('other billing paths', () => {
  it('prices a cash sale at the retailer rate, charges IGST out of state and settles it', async () => {
    const a = as(admin);
    const r = await ok(a.post('/retailers', { shopName: 'Hosur Mart', ownerName: 'Mani', stateCode: '33', phone: '9000000000', address: 'Hosur 635109' }), 201);
    await ok(a.put(`/retailers/${r.id}/prices/${ids.rice}`, { price: 44 }));
    const oilRate = await ok(a.post('/sales/preview', { retailerId: r.id, warehouseId: ids.a, lines: [{ productId: ids.oil, unit: 'BTL', qty: 1, rate: 100 }] }));
    expect([Number(oilRate.igst), Number(oilRate.cgst)]).toEqual([5, 0]);
    const sale = await ok(a.post('/sales', { retailerId: r.id, warehouseId: ids.a, paymentType: 'CASH', payment: { method: 'CASH' }, lines: [{ productId: ids.rice, unit: 'BAG', qty: 1 }] }), 201);
    expect([Number(sale.total), Number(sale.paid), sale.interState]).toEqual([1100, 1100, true]);
    await reconciled();
  });

  it('raises a debit note, then settles it from an advance and refunds the rest', async () => {
    const a = as(admin);
    const note = await ok(a.post(`/sales/${ids.riceSale}/debit-note`, { reason: 'Freight', amount: 500, gstRate: 18 }), 201);
    expect(Number(note.total)).toBe(590);
    const advance = await ok(a.post('/payments', { direction: 'IN', partyId: ids.retailer, method: 'CASH', amount: 100000 }), 201);
    expect(Number(advance.unallocated)).toBe(100000);
    const used = await ok(a.post(`/payments/${advance.id}/allocate`));
    const left = Number(used.unallocated);
    expect(left).toBeLessThan(100000);
    expect(Number((await ok(a.get(`/sales/${note.id}`))).balance)).toBe(0);
    await reconciled();
    expect((await a.post(`/payments/${advance.id}/refund`, { amount: left + 1, method: 'CASH' })).status).toBe(400);
    expect(Number((await ok(a.post(`/payments/${advance.id}/refund`, { amount: left, method: 'CASH' }))).unallocated)).toBe(0);
    await reconciled();
  });

  it('records an expense and blocks manual journals on control accounts', async () => {
    const a = as(admin);
    const id = async (code: string) => (await db.account.findUniqueOrThrow({ where: { code } })).id;
    await ok(a.post('/accounting/expenses', { accountId: await id('6000'), paidFromId: await id('1000'), amount: 1180, inputGst: 180 }), 201);
    expect(await gl('6000')).toBe(1000);
    const res = await a.post('/accounting/journals', { narration: 'Force receivable', lines: [{ accountId: await id('1100'), debit: 10 }, { accountId: await id('3000'), credit: 10 }] });
    expect(res.status).toBe(400);
  });
});

describe('vehicles', () => {
  it('registers a lorry once, flags lapsed documents and respects warehouse access', async () => {
    const a = as(admin);
    const lorry = { number: 'ka-28 ab 1234', type: 'LORRY', warehouseId: ids.a, driverName: 'Basavaraj', insuranceExpiry: '2020-01-01' };
    expect((await ok(a.post('/vehicles', lorry), 201)).number).toBe('KA28AB1234');
    expect((await a.post('/vehicles', lorry)).status).toBe(409);
    expect((await a.post('/vehicles', { ...lorry, number: '!!' })).status).toBe(400);
    const row = (await ok(a.get('/vehicles?q=KA 28 AB'))).rows[0];
    expect(row).toMatchObject({ number: 'KA28AB1234', warehouseName: 'Warehouse A', insuranceExpiry: '2020-01-01', alerts: ['Insurance expired'], onTrip: null });
    await ok(a.post('/admin/users', { name: 'B manager', email: 'fleet@test.local', password: 'Fleet-pass-1', role: 'WAREHOUSE_MANAGER', warehouseIds: [ids.b] }), 201);
    const manager = as(await login('fleet@test.local', 'Fleet-pass-1'));
    expect((await ok(manager.get('/vehicles'))).total).toBe(0);
    expect((await manager.put(`/vehicles/${row.id}`, { ...lorry, warehouseId: ids.b })).status).toBe(403);
  });
});

describe('printable bills', () => {
  it('produces a PDF for every kind of bill and keeps other warehouses out', async () => {
    const found: [string, number][] = [];
    for (const [path, model] of [['sales', db.salesInvoice], ['credit-notes', db.creditNote], ['deliveries', db.delivery], ['transfers', db.stockTransfer], ['payments', db.payment], ['purchase-orders', db.purchaseOrder], ['purchase-invoices', db.purchaseInvoice], ['purchase-returns', db.purchaseReturn]] as [string, any][]) {
      const row = await model.findFirst();
      expect(row, path).toBeTruthy();
      found.push([path, row.id]);
    }
    for (const [path, id] of found) {
      const res = await as(admin).get(`/${path}/${id}/pdf?download=1`).buffer(true).parse((r, done) => { const chunks: Buffer[] = []; r.on('data', (c) => chunks.push(c)); r.on('end', () => done(null, Buffer.concat(chunks))); });
      expect(res.status, path).toBe(200);
      expect(res.headers['content-disposition'], path).toContain('attachment');
      expect((res.body as Buffer).subarray(0, 4).toString(), path).toBe('%PDF');
      expect((await request(app).get(`/api/${path}/${id}/pdf`)).status, path).toBe(401);
    }
    const order = await db.purchaseOrder.findFirstOrThrow({ where: { warehouseId: ids.a } });
    const manager = as(await login('fleet@test.local', 'Fleet-pass-1'));
    expect((await manager.get(`/purchase-orders/${order.id}/pdf`)).status).toBe(403);
  });
});

describe('security', () => {
  it('10. keeps a warehouse manager out of other warehouses', async () => {
    await ok(as(admin).post('/admin/users', { name: 'Manager B', email: 'mb@test.local', role: 'WAREHOUSE_MANAGER', password: 'Manager-pass-1', warehouseIds: [ids.b] }), 201);
    const m = as(await login('mb@test.local', 'Manager-pass-1'));
    expect((await m.get(`/inventory/stock?warehouseId=${ids.a}`)).status).toBe(403);
    expect((await m.get(`/dashboard?warehouseId=${ids.a}`)).status).toBe(403);
    expect((await m.get(`/sales/${ids.riceSale}`)).status).toBe(403);
    expect((await m.get(`/sales/${ids.riceSale}/pdf`)).status).toBe(403);
    expect((await m.get(`/reports/warehouse-stock?warehouseId=${ids.a}`)).status).toBe(403);
    expect((await m.post('/inventory/adjustments', { type: 'OUT', warehouseId: ids.a, productId: ids.rice, unit: 'KG', qty: 1, reason: 'Not mine' })).status).toBe(403);
    expect((await m.post('/transfers', { fromId: ids.a, toId: ids.a, lines: [{ productId: ids.rice, unit: 'KG', qty: 1 }] })).status).toBe(400);
    const own = await ok(m.get('/inventory/batches'));
    expect(own.rows.every((r: any) => r.warehouseId === ids.b)).toBe(true);
    const sales = await ok(m.get('/sales'));
    expect(sales.total).toBe(1);
    expect(sales.rows.every((r: any) => r.warehouseId === ids.b)).toBe(true);
    expect((await m.get('/reports/trial-balance')).status).toBe(403);
    expect((await m.get('/admin/users')).status).toBe(403);
    expect((await ok(m.get('/retailers'))).rows[0]).not.toHaveProperty('outstanding');
  });

  it('rejects missing, forged and revoked tokens', async () => {
    expect((await request(app).get('/api/dashboard')).status).toBe(401);
    expect((await as('not.a.token').get('/dashboard')).status).toBe(401);
    const t = await login('driver@test.local', 'Driver-pass-1');
    await ok(as(t).post('/auth/password', { current: 'Driver-pass-1', next: 'Driver-pass-2' }));
    expect((await as(t).get('/auth/me')).status).toBe(401);
  });

  it('locks an account after five wrong passwords and audits changes without storing secrets', async () => {
    for (let i = 0; i < 5; i++) await request(app).post('/api/auth/login').send({ email: 'mb@test.local', password: 'wrong' });
    expect((await request(app).post('/api/auth/login').send({ email: 'mb@test.local', password: 'Manager-pass-1' })).status).toBe(401);
    const log = await db.auditLog.findMany({ where: { entity: 'admin', action: 'POST' } });
    expect(log.length).toBeGreaterThan(0);
    expect(JSON.stringify(log)).not.toContain('Manager-pass-1');
  });

  it('refuses a disguised upload and a cross-site request', async () => {
    const res = await request(app).post(`/api/purchase-invoices/${ids.pinv}/attachment`).set('Authorization', `Bearer ${admin}`).attach('file', Buffer.from('<script>alert(1)</script>'), 'bill.pdf');
    expect(res.status).toBe(400);
    expect((await as(admin).post('/categories', {}).set('Origin', 'https://evil.example')).status).toBe(403);
  });

  it('will not store an unbalanced journal even if code tries', async () => {
    const account = await db.account.findFirstOrThrow();
    await expect(db.journalEntry.create({ data: { number: 'X', date: new Date(), narration: 'x', refType: 'X', createdById: 1, lines: { create: [{ accountId: account.id, debit: 5 }] } } })).rejects.toThrow(/Unbalanced/);
  });
});

describe('dashboard and reports', () => {
  it('computes the dashboard from the database', async () => {
    const d = await ok(as(admin).get('/dashboard'));
    expect(Number(d.sales.year)).toBe(19690);
    // Retailer outstanding on screen must equal receivables less advances in the ledger.
    expect(Number(d.receivable)).toBeCloseTo((await gl('1100')) + (await gl('2200')), 2);
    expect(d.warehouseStock).toHaveLength(2);
    expect(Number(d.inventoryValue)).toBeCloseTo(await gl('1200'), 1);
  });

  it('balances the books', async () => {
    const a = as(admin);
    const tb = await ok(a.get('/reports/trial-balance'));
    expect(Number(tb.totals.debit)).toBe(Number(tb.totals.credit));
    const bs = await ok(a.get('/reports/balance-sheet'));
    expect(Number(bs.rows.at(-1).amount)).toBe(0);
    const cf = await ok(a.get('/reports/cash-flow'));
    expect(Number(cf.rows.at(-1).amount)).toBeCloseTo((await gl('1000')) + (await gl('1010')), 2);
  });

  it('renders every report on screen, in Excel and in PDF', async () => {
    const a = as(admin);
    const list = await ok(a.get('/reports'));
    expect(list.length).toBeGreaterThanOrEqual(30);
    for (const r of list) {
      const query = r.key === 'retailer-ledger' ? `retailerId=${ids.retailer}` : r.key === 'supplier-ledger' ? `supplierId=${ids.supplier}` : '';
      for (const format of ['json', 'xlsx', 'pdf']) {
        const res = await a.get(`/reports/${r.key}?format=${format}&${query}`);
        expect(res.status, `${r.key} ${format}`).toBe(200);
      }
    }
  });
});
