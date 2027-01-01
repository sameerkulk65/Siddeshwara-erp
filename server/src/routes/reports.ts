import { Router } from 'express';
import { z } from 'zod';
import { assertCompanyWide, can, type AuthUser } from '../lib/auth.js';
import { isoDate, parse, today, zDate } from '../lib/common.js';
import { notFound } from '../lib/errors.js';
import { defaultFrom, REPORTS, type Report } from '../reports/definitions.js';
import { toExcel, toPdf } from '../reports/export.js';

export const reports = Router();
const id = z.coerce.number().int().positive().optional();

const GROUP_PERMISSION: Record<string, string[]> = {
  Sales: ['sales.view'], Purchases: ['purchase.view'], Inventory: ['inventory.view'], Outstanding: ['payment.view'],
  GST: ['accounting.view'], Finance: ['accounting.view'], Accounting: ['accounting.view'],
};
const allowed = (u: AuthUser, r: Report) => GROUP_PERMISSION[r.group].some((p) => u.permissions.has(p)) && (!r.companyWide || u.allWarehouses);

reports.get('/reports', can('reports.view', 'accounting.view'), (req, res) => {
  res.json(REPORTS.filter((r) => allowed(req.user, r)).map(({ key, title, group, filters }) => ({ key, title, group, filters })));
});

reports.get('/reports/:key', can('reports.view', 'accounting.view'), async (req, res) => {
  const report = REPORTS.find((r) => r.key === req.params.key);
  if (!report) throw notFound('Report');
  if (report.companyWide) assertCompanyWide(req.user);
  if (!allowed(req.user, report)) throw notFound('Report');
  const q = parse(z.object({ from: zDate.optional(), to: zDate.optional(), warehouseId: id, productId: id, retailerId: id, supplierId: id, format: z.enum(['json', 'xlsx', 'pdf']).default('json') }), req.query);
  const params = { ...q, from: q.from ?? defaultFrom(), to: q.to ?? today() };
  const data = await report.run(params, req.user);
  if (q.format === 'json') return void res.json({ title: report.title, ...data });
  const subtitle = [report.filters.includes('from') ? `From ${isoDate(params.from)}` : '', report.filters.includes('to') ? `to ${isoDate(params.to)}` : `As on ${isoDate(today())}`].filter(Boolean).join(' ');
  const name = `${report.key}-${isoDate(today())}`;
  if (q.format === 'xlsx') await toExcel(res, name, report.title, subtitle, data);
  else toPdf(res, name, report.title, subtitle, data);
});
