import { describe, expect, it } from 'vitest';
import { computeLine, gstinCheckDigit, isValidGstin } from '../src/lib/gst.js';
import { fyLabel } from '../src/lib/common.js';
import { amountInWords } from '../src/reports/amountInWords.js';

const n = (c: ReturnType<typeof computeLine>) => Object.fromEntries(Object.entries(c).map(([k, v]) => [k, Number(v)]));

describe('GST', () => {
  it('splits intra-state tax into CGST and SGST', () => {
    expect(n(computeLine({ qty: 10, rate: 100, gstRate: 5, inclusive: false, interState: false }))).toMatchObject({ taxable: 1000, cgst: 25, sgst: 25, igst: 0, total: 1050 });
  });
  it('charges IGST between states', () => {
    expect(n(computeLine({ qty: 10, rate: 100, gstRate: 18, inclusive: false, interState: true }))).toMatchObject({ igst: 180, cgst: 0, total: 1180 });
  });
  it('extracts tax from an inclusive price without changing the price', () => {
    for (const interState of [true, false])
      expect(n(computeLine({ qty: 3, rate: 99.99, gstRate: 18, inclusive: true, interState })).total).toBe(299.97);
  });
  it('applies discount before tax', () => {
    expect(n(computeLine({ qty: 2, rate: 500, discountPct: 10, gstRate: 5, inclusive: false, interState: false }))).toMatchObject({ discount: 100, taxable: 900, total: 945 });
  });
  it('validates the GSTIN check digit', () => {
    const base = '29ABCDE1234F1Z';
    const good = base + gstinCheckDigit(base);
    expect(isValidGstin(good)).toBe(true);
    expect(isValidGstin(base + (good[14] === 'A' ? 'B' : 'A'))).toBe(false);
  });
});

describe('Indian conventions', () => {
  it('runs the financial year April to March', () => {
    expect(fyLabel(new Date('2027-01-01'))).toBe('26-27');
    expect(fyLabel(new Date('2027-03-31'))).toBe('26-27');
    expect(fyLabel(new Date('2027-04-01'))).toBe('27-28');
    expect(fyLabel(new Date('2009-05-01'))).toBe('09-10');
  });
  it('writes amounts in lakh and crore', () => {
    expect(amountInWords(12345678.5)).toBe('Rupees One Crore Twenty Three Lakh Forty Five Thousand Six Hundred Seventy Eight and Fifty Paise Only');
  });
});
