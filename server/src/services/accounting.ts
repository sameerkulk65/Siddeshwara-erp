import type { AccountType } from '@prisma/client';
import type { Tx } from '../db.js';
import { bad } from '../lib/errors.js';
import { D, Dec, r2 } from '../lib/money.js';
import { nextNumber } from '../lib/common.js';

export const ACC = {
  CASH: '1000', BANK: '1010', AR: '1100', SUPPLIER_ADV: '1110', INVENTORY: '1200', TRANSIT: '1210',
  IN_CGST: '1300', IN_SGST: '1301', IN_IGST: '1302',
  AP: '2000', GRNI: '2010', OUT_CGST: '2100', OUT_SGST: '2101', OUT_IGST: '2102', RETAILER_ADV: '2200',
  CAPITAL: '3000', SALES: '4000', SALES_RETURNS: '4010', OTHER_INCOME: '4100',
  COGS: '5000', STOCK_LOSS: '5100', PRICE_VARIANCE: '5200', ROUND_OFF: '5300',
} as const;

export const SYSTEM_ACCOUNTS: [string, string, AccountType, ('cash' | 'bank')?][] = [
  [ACC.CASH, 'Cash in Hand', 'ASSET', 'cash'], [ACC.BANK, 'Bank Account', 'ASSET', 'bank'],
  [ACC.AR, 'Accounts Receivable', 'ASSET'], [ACC.SUPPLIER_ADV, 'Advances to Suppliers', 'ASSET'],
  [ACC.INVENTORY, 'Inventory', 'ASSET'], [ACC.TRANSIT, 'Stock in Transit', 'ASSET'],
  [ACC.IN_CGST, 'Input CGST', 'ASSET'], [ACC.IN_SGST, 'Input SGST', 'ASSET'], [ACC.IN_IGST, 'Input IGST', 'ASSET'],
  [ACC.AP, 'Accounts Payable', 'LIABILITY'], [ACC.GRNI, 'Goods Received Not Invoiced', 'LIABILITY'],
  [ACC.OUT_CGST, 'Output CGST', 'LIABILITY'], [ACC.OUT_SGST, 'Output SGST', 'LIABILITY'], [ACC.OUT_IGST, 'Output IGST', 'LIABILITY'],
  [ACC.RETAILER_ADV, 'Advances from Retailers', 'LIABILITY'], [ACC.CAPITAL, "Owner's Capital", 'EQUITY'],
  [ACC.SALES, 'Sales', 'INCOME'], [ACC.SALES_RETURNS, 'Sales Returns', 'INCOME'], [ACC.OTHER_INCOME, 'Other Income', 'INCOME'],
  [ACC.COGS, 'Cost of Goods Sold', 'EXPENSE'], [ACC.STOCK_LOSS, 'Stock Loss and Damage', 'EXPENSE'],
  [ACC.PRICE_VARIANCE, 'Purchase Price Variance', 'EXPENSE'], [ACC.ROUND_OFF, 'Round Off', 'EXPENSE'],
];
export const EXPENSE_ACCOUNTS: [string, string][] = [
  ['6000', 'Rent'], ['6010', 'Salaries and Wages'], ['6020', 'Transport and Freight'],
  ['6030', 'Electricity and Utilities'], ['6040', 'Repairs and Maintenance'], ['6090', 'Miscellaneous Expenses'],
];

export interface PostLine { code?: string; accountId?: number; debit?: Dec | number; credit?: Dec | number; retailerId?: number; supplierId?: number }
export interface PostInput {
  date: Date; narration: string; refType: string; refId?: number; warehouseId?: number | null; userId: number; lines: PostLine[];
}

/** The only way money is posted. Rejects entries that do not balance. */
export async function post(t: Tx, input: PostInput) {
  const codes = [...new Set(input.lines.flatMap((l) => (l.code ? [l.code] : [])))];
  const accounts = await t.account.findMany({ where: { code: { in: codes } } });
  const byCode = new Map(accounts.map((a) => [a.code, a.id]));

  const lines = [];
  let debit = D(0), credit = D(0);
  for (const l of input.lines) {
    // A negative amount on one side is the same as a positive amount on the other.
    const net = r2(D(l.debit ?? 0).minus(l.credit ?? 0));
    if (net.isZero()) continue;
    const accountId = l.accountId ?? byCode.get(l.code!);
    if (!accountId) throw new Error(`Unknown account ${l.code}`);
    const line = { accountId, debit: net.gt(0) ? net : D(0), credit: net.lt(0) ? net.neg() : D(0), retailerId: l.retailerId, supplierId: l.supplierId };
    debit = debit.plus(line.debit); credit = credit.plus(line.credit);
    lines.push(line);
  }
  if (!debit.eq(credit)) throw bad(`Journal entry does not balance (debit ${debit}, credit ${credit}).`);
  if (!lines.length) return null;
  return t.journalEntry.create({
    data: {
      number: await nextNumber(t, 'JV', input.date), date: input.date, narration: input.narration,
      refType: input.refType, refId: input.refId, warehouseId: input.warehouseId ?? null, createdById: input.userId,
      lines: { create: lines },
    },
  });
}
