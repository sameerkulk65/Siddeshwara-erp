import type { Request } from 'express';
import { z } from 'zod';
import { db, type Tx } from '../db.js';
import { bad } from './errors.js';

/** Business dates are calendar dates in India, stored as UTC midnight. */
export const today = () => new Date(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()) + 'T00:00:00Z');
export const addDays = (d: Date, n: number) => new Date(d.getTime() + n * 86400000);
export const isoDate = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : '');

/** Financial year runs April to March. */
export const fyStart = (d: Date) => new Date(Date.UTC(d.getUTCMonth() >= 3 ? d.getUTCFullYear() : d.getUTCFullYear() - 1, 3, 1));
export const fyLabel = (d: Date) => { const y = fyStart(d).getUTCFullYear() % 100; return [y, (y + 1) % 100].map((n) => String(n).padStart(2, '0')).join('-'); };

export async function nextNumber(t: Tx, prefix: string, date: Date) {
  const key = `${prefix}/${fyLabel(date)}`;
  const s = await t.sequence.upsert({ where: { key }, create: { key, value: 1 }, update: { value: { increment: 1 } } });
  return `${key}/${String(s.value).padStart(5, '0')}`;
}

export const zDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use the date format YYYY-MM-DD')
  .transform((s) => new Date(s + 'T00:00:00Z'))
  .refine((d) => !Number.isNaN(d.getTime()), 'Invalid date');

/** A document date may be back-dated but not in the future. */
export function docDate(d?: Date) {
  const date = d ?? today();
  if (date > today()) throw bad('The date cannot be in the future.');
  return date;
}

export function parse<S extends z.ZodTypeAny>(schema: S, data: unknown): z.output<S> {
  const r = schema.safeParse(data);
  if (!r.success) throw bad(r.error.issues.map((i) => `${i.path.join('.') || 'request'}: ${i.message}`).join('; '));
  return r.data;
}

export const idParam = (req: Request, name = 'id') => parse(z.coerce.number().int().positive(), req.params[name]);

export const listQuery = z.object({
  q: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().positive().default(1),
  pageSize: z.coerce.number().int().positive().max(500).default(20),
  warehouseId: z.coerce.number().int().positive().optional(),
  from: zDate.optional(),
  to: zDate.optional(),
  status: z.string().max(30).optional(),
  productId: z.coerce.number().int().positive().optional(),
  retailerId: z.coerce.number().int().positive().optional(),
  supplierId: z.coerce.number().int().positive().optional(),
});

export async function paginate<T>(model: { count: (a: any) => Promise<number>; findMany: (a: any) => Promise<T[]> }, args: { where?: any; [k: string]: any }, q: { page: number; pageSize: number }) {
  const [total, rows] = await Promise.all([
    model.count({ where: args.where }),
    model.findMany({ ...args, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
  ]);
  return { rows, total, page: q.page, pageSize: q.pageSize };
}

export const dateRange = (q: { from?: Date; to?: Date }) => (q.from || q.to ? { gte: q.from, lte: q.to } : undefined);
export const like = (q: string) => ({ contains: q, mode: 'insensitive' as const });

export const DEFAULT_SETTINGS = {
  company: { name: 'Siddeshwara Enterprises', gstin: '', stateCode: '29', address: '', city: 'Bijapur', phone: '', email: '', bankDetails: '', upiId: '' },
  invoice: { prefix: 'INV', terms: 'Goods once sold are subject to our return policy.', footer: 'This is a computer generated invoice.', priceInclusive: false, roundOff: true },
  gst: { rates: [0, 0.25, 3, 5, 18, 40], eInvoiceEnabled: false, eWayBillThreshold: 50000 },
  backup: { enabled: false, time: '02:00', retentionDays: 14 },
  inventory: { expiryAlertDays: 30 },
};
export type Settings = typeof DEFAULT_SETTINGS;

export async function getSettings(t: Tx = db): Promise<Settings> {
  const rows = await t.setting.findMany();
  const out: any = structuredClone(DEFAULT_SETTINGS);
  for (const r of rows) if (r.key in out) out[r.key] = { ...out[r.key], ...(r.value as object) };
  return out;
}
