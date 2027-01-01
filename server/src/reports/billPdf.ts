// Printable documents other than the GST invoice and credit note: challans, vouchers and purchase papers.
import type { Response } from 'express';
import type { Settings } from '../lib/common.js';
import { STATES } from '../lib/states.js';
import { amountInWords } from './amountInWords.js';
import { money, start, table, type Col } from './invoicePdf.js';

export interface Bill {
  title: string; number: string; meta: [string, unknown][];
  party: { label: string; name: string; lines: (string | null | undefined)[] };
  columns: Col[]; rows: string[][]; totals?: [string, unknown][]; grand?: unknown; notes?: string[]; signatures: string[];
}

export function billPdf(res: Response, s: Settings, bill: Bill, download: boolean) {
  const doc = start(res, bill.number.replaceAll('/', '-'), download);
  const c = s.company;
  doc.font('Helvetica-Bold').fontSize(15).text(c.name, 36, 36, { width: 300 });
  doc.font('Helvetica').fontSize(8).text([c.address, c.address.includes(c.city) ? '' : c.city, c.phone, c.email].filter(Boolean).join(', '), { width: 300 });
  doc.text(`GSTIN: ${c.gstin || 'Not registered'}   State: ${STATES[c.stateCode] ?? ''} (${c.stateCode})`, { width: 300 });
  const afterCompany = doc.y;
  doc.font('Helvetica-Bold').fontSize(13).text(bill.title, 350, 36, { width: 209, align: 'right' });
  doc.font('Helvetica').fontSize(8);
  for (const [k, v] of bill.meta) if (v) doc.text(`${k}: ${v}`, 350, doc.y, { width: 209, align: 'right' });
  doc.y = Math.max(afterCompany, doc.y) + 10;
  doc.font('Helvetica-Bold').fontSize(9).text(bill.party.label, 36);
  doc.text(bill.party.name);
  doc.font('Helvetica').fontSize(8);
  for (const line of bill.party.lines) if (line) doc.text(line, { width: 320 });
  doc.moveDown(0.8);
  table(doc, bill.columns, bill.rows);

  doc.moveDown(0.6);
  for (const [k, v] of bill.totals ?? []) {
    if (!Number(v)) continue;
    const y = doc.y;
    doc.font('Helvetica').fontSize(8).text(k, 370, y, { width: 100 }).text(money(v), 470, y, { width: 89, align: 'right' });
  }
  if (bill.grand !== undefined) {
    const y = doc.y + 3;
    doc.font('Helvetica-Bold').fontSize(11).text('Total (Rs.)', 370, y).text(money(bill.grand), 450, y, { width: 109, align: 'right' });
    doc.fontSize(8).text(amountInWords(Number(bill.grand)), 36, doc.y + 6, { width: 520 });
  }
  doc.font('Helvetica').fontSize(8).moveDown(0.8);
  for (const note of bill.notes ?? []) doc.text(note, 36, doc.y, { width: 520 });

  if (doc.y > doc.page.height - 130) doc.addPage();
  const y = doc.y + 44;
  const width = 523 / bill.signatures.length;
  bill.signatures.forEach((label, i) => doc.text(label, 36 + i * width, y, { width, align: i === 0 ? 'left' : i === bill.signatures.length - 1 ? 'right' : 'center' }));
  doc.end();
}
