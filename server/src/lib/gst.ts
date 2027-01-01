import { D, Dec, r2 } from './money.js';

export interface GstInput {
  qty: Dec | number | string;
  rate: Dec | number | string;
  discountPct?: Dec | number | string;
  gstRate: Dec | number | string;
  inclusive: boolean;
  interState: boolean;
}

export function computeLine(i: GstInput) {
  const gross = r2(D(i.qty).times(i.rate));
  const discount = r2(gross.times(i.discountPct ?? 0).div(100));
  const net = gross.minus(discount);
  const rate = D(i.gstRate);
  let taxable = i.inclusive ? r2(net.times(100).div(rate.plus(100))) : net;
  let cgst = D(0), sgst = D(0), igst = D(0);
  if (i.interState) {
    igst = i.inclusive ? net.minus(taxable) : r2(taxable.times(rate).div(100));
  } else {
    // CGST and SGST are always equal; in inclusive mode the taxable value absorbs the odd paisa.
    cgst = sgst = r2(taxable.times(rate).div(200));
    if (i.inclusive) taxable = net.minus(cgst).minus(sgst);
  }
  return { discount, taxable, cgst, sgst, igst, total: taxable.plus(cgst).plus(sgst).plus(igst) };
}

const GSTIN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/** Format and check-digit validation of a GSTIN. */
export function isValidGstin(g: string): boolean {
  if (!GSTIN.test(g)) return false;
  return gstinCheckDigit(g.slice(0, 14)) === g[14];
}

export function gstinCheckDigit(first14: string): string {
  let total = 0;
  for (let i = 0; i < 14; i++) {
    const p = CHARS.indexOf(first14[i]) * (i % 2 ? 2 : 1);
    total += Math.floor(p / 36) + (p % 36);
  }
  return CHARS[(36 - (total % 36)) % 36];
}
