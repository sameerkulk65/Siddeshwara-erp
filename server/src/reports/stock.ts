import { db } from '../db.js';
import { like } from '../lib/common.js';
import { D, r2 } from '../lib/money.js';

/** Saleable and damaged stock per product, valued at the cost of the layers actually held. */
export async function stockSummary(f: { warehouseId?: number | { in: number[] }; q?: string; productId?: number }) {
  const products = await db.product.findMany({
    where: { id: f.productId, ...(f.q ? { OR: [{ name: like(f.q) }, { sku: like(f.q) }, { barcode: f.q }] } : {}) },
    include: { category: true }, orderBy: { name: 'asc' },
  });
  const batches = await db.stockBatch.findMany({ where: { qty: { gt: 0 }, warehouseId: f.warehouseId, productId: { in: products.map((p) => p.id) } } });
  return products.map((p) => {
    let qty = D(0), damaged = D(0), value = D(0);
    for (const b of batches) {
      if (b.productId !== p.id) continue;
      if (b.damaged) damaged = damaged.plus(b.qty); else qty = qty.plus(b.qty);
      value = value.plus(r2(b.qty.times(b.unitCost)));
    }
    return { productId: p.id, sku: p.sku, name: p.name, category: p.category.name, unit: p.baseUnit, qty, damaged, minStock: p.minStock, value, low: p.active && qty.lte(p.minStock) && p.minStock.gt(0) };
  });
}
