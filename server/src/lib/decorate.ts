import { db } from '../db.js';

/** Adds readable names beside the foreign keys in a set of rows. */
export async function decorate<T extends Record<string, any>>(rows: T[]): Promise<any[]> {
  const ids = (...keys: string[]) => [...new Set(rows.flatMap((r) => keys.map((k) => r[k]).filter((v) => typeof v === 'number')))] as number[];
  const map = async (list: number[], load: (where: any) => Promise<any[]>, name: (x: any) => string) =>
    new Map(list.length ? (await load({ id: { in: list } })).map((x) => [x.id, name(x)]) : []);
  const [warehouses, suppliers, retailers, products, users] = await Promise.all([
    map(ids('warehouseId', 'fromId', 'toId'), (where) => db.warehouse.findMany({ where }), (x) => x.name),
    map(ids('supplierId'), (where) => db.supplier.findMany({ where }), (x) => x.name),
    map(ids('retailerId'), (where) => db.retailer.findMany({ where }), (x) => x.shopName),
    map(ids('productId'), (where) => db.product.findMany({ where }), (x) => x.name),
    map(ids('createdById', 'userId', 'assigneeId', 'requestedById', 'approvedById', 'receivedById'), (where) => db.user.findMany({ where }), (x) => x.name),
  ]);
  return rows.map((r) => ({
    ...r,
    warehouseName: warehouses.get(r.warehouseId), fromName: warehouses.get(r.fromId), toName: warehouses.get(r.toId),
    supplierName: suppliers.get(r.supplierId), retailerName: retailers.get(r.retailerId), productName: products.get(r.productId) ?? r.productName,
    createdByName: users.get(r.createdById), userName: users.get(r.userId) ?? r.userName, assigneeName: users.get(r.assigneeId),
    requestedByName: users.get(r.requestedById), approvedByName: users.get(r.approvedById), receivedByName: users.get(r.receivedById),
  }));
}
export const decorateOne = async <T extends Record<string, any>>(row: T) => (await decorate([row]))[0];
