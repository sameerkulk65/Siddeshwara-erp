import type { Response } from 'express';
import PDFDocument from 'pdfkit';
import { isoDate, type Settings } from '../lib/common.js';
import { STATES } from '../lib/states.js';
import { D } from '../lib/money.js';
import { amountInWords } from './amountInWords.js';

export const money = (v: any) => Number(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export type Col = { label: string; width: number; align?: 'left' | 'right' };

export function table(doc: PDFKit.PDFDocument, cols: Col[], rows: string[][]) {
  const left = 36;
  const draw = (cells: string[], bold: boolean) => {
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8);
    const height = Math.max(...cells.map((c, i) => doc.heightOfString(c, { width: cols[i].width - 6 }))) + 6;
    if (doc.y + height > doc.page.height - 60) { doc.addPage(); if (!bold) draw(cols.map((c) => c.label), true); doc.font('Helvetica'); }
    const y = doc.y;
    let x = left;
    cells.forEach((c, i) => { doc.text(c, x + 3, y + 3, { width: cols[i].width - 6, align: cols[i].align ?? 'left' }); x += cols[i].width; });
    doc.moveTo(left, y + height).lineTo(x, y + height).lineWidth(bold ? 1 : 0.4).strokeColor('#999').stroke();
    doc.y = y + height;
  };
  draw(cols.map((c) => c.label), true);
  rows.forEach((r) => draw(r, false));
  doc.x = left;
}

export function start(res: Response, filename: string, download: boolean) {
  const doc = new PDFDocument({ size: 'A4', margin: 36 });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `${download ? 'attachment' : 'inline'}; filename="${filename}.pdf"`);
  doc.pipe(res);
  return doc;
}

function header(doc: PDFKit.PDFDocument, s: Settings, title: string, meta: [string, string][], party: any, partyStateCode: string, from?: string) {
  const c = s.company;
  doc.font('Helvetica-Bold').fontSize(15).text(c.name, 36, 36);
  doc.font('Helvetica').fontSize(8).text([c.address, c.address.includes(c.city) ? '' : c.city, c.phone, c.email].filter(Boolean).join(', '), { width: 300 });
  doc.text(`GSTIN: ${c.gstin || 'Not registered'}   State: ${STATES[c.stateCode] ?? ''} (${c.stateCode})`);
  if (from) doc.text(`Dispatched from: ${from}`, { width: 300 });
  const afterCompany = doc.y;
  doc.font('Helvetica-Bold').fontSize(13).text(title, 360, 36, { width: 199, align: 'right' });
  doc.fontSize(8);
  for (const [k, v] of meta) doc.font('Helvetica').text(`${k}: ${v}`, 360, doc.y, { width: 199, align: 'right' });
  doc.y = Math.max(afterCompany, doc.y) + 10;
  doc.font('Helvetica-Bold').fontSize(9).text('Billed to', 36);
  doc.text(party.shopName);
  doc.font('Helvetica').fontSize(8).text(`${party.ownerName}, ${party.phone}`).text([party.address, party.city].filter(Boolean).join(', '), { width: 300 });
  doc.text(`GSTIN: ${party.gstin || 'Unregistered'}   Place of supply: ${STATES[partyStateCode] ?? ''} (${partyStateCode})`);
  doc.moveDown(0.8);
}

/** Tax summary by HSN and rate, as required on a GST invoice. */
export function hsnSummary(lines: any[]) {
  const map = new Map<string, any>();
  for (const l of lines) {
    const key = `${l.hsn}|${l.gstRate}`;
    const row = map.get(key) ?? { hsn: l.hsn, gstRate: l.gstRate, taxable: D(0), cgst: D(0), sgst: D(0), igst: D(0) };
    for (const k of ['taxable', 'cgst', 'sgst', 'igst']) row[k] = row[k].plus(l[k]);
    map.set(key, row);
  }
  return [...map.values()];
}

function totals(doc: PDFKit.PDFDocument, rows: [string, any][], grand: any) {
  doc.moveDown(0.5);
  for (const [k, v] of rows) {
    if (Number(v) === 0) continue;
    const y = doc.y;
    doc.font('Helvetica').fontSize(8).text(k, 370, y, { width: 100 }).text(money(v), 470, y, { width: 89, align: 'right' });
  }
  const y = doc.y + 3;
  doc.font('Helvetica-Bold').fontSize(11).text('Total (Rs.)', 370, y).text(money(grand), 450, y, { width: 109, align: 'right' });
  doc.fontSize(8).text(amountInWords(Number(grand)), 36, doc.y + 6, { width: 520 });
  doc.moveDown(0.8);
}

function body(doc: PDFKit.PDFDocument, lines: any[], interState: boolean) {
  table(doc, [
    { label: '#', width: 20 }, { label: 'Item', width: 163 }, { label: 'HSN', width: 45 }, { label: 'Qty', width: 55, align: 'right' },
    { label: 'Rate', width: 55, align: 'right' }, { label: 'Taxable', width: 70, align: 'right' }, { label: 'GST %', width: 40, align: 'right' }, { label: 'Amount', width: 75, align: 'right' },
  ], lines.map((l, i) => [String(i + 1), l.description + (Number(l.discountPct) > 0 ? ` (disc ${Number(l.discountPct)}%)` : ''), l.hsn, `${Number(l.qty)} ${l.unit}`, l.rate === undefined ? '' : money(l.rate), money(l.taxable), String(Number(l.gstRate)), money(l.total)]));
  doc.moveDown(0.8);
  const tax: Col[] = interState
    ? [{ label: 'HSN', width: 80 }, { label: 'Rate %', width: 60, align: 'right' }, { label: 'Taxable', width: 100, align: 'right' }, { label: 'IGST', width: 90, align: 'right' }]
    : [{ label: 'HSN', width: 80 }, { label: 'Rate %', width: 60, align: 'right' }, { label: 'Taxable', width: 100, align: 'right' }, { label: 'CGST', width: 90, align: 'right' }, { label: 'SGST', width: 90, align: 'right' }];
  table(doc, tax, hsnSummary(lines).map((r) => [r.hsn, String(Number(r.gstRate)), money(r.taxable), ...(interState ? [money(r.igst)] : [money(r.cgst), money(r.sgst)])]));
}

export function invoicePdf(res: Response, inv: any, s: Settings, download: boolean) {
  const doc = start(res, inv.number.replaceAll('/', '-'), download);
  const meta: [string, string][] = [['No', inv.number], ['Date', isoDate(inv.date)], ['Due', isoDate(inv.dueDate)], ['Type', inv.paymentType]];
  if (inv.irn) meta.push(['IRN', inv.irn]);
  if (inv.ewayBillNo) meta.push(['E-way bill', inv.ewayBillNo]);
  if (inv.vehicleNo) meta.push(['Vehicle', inv.vehicleNo]);
  header(doc, s, inv.docType === 'DEBIT_NOTE' ? 'DEBIT NOTE' : 'TAX INVOICE', meta, inv.retailer, inv.placeOfSupply, `${inv.warehouse.name}, ${inv.warehouse.address}`);
  body(doc, inv.lines, inv.interState);
  totals(doc, [['Discount given', inv.discount], ['Taxable value', inv.taxable], ['CGST', inv.cgst], ['SGST', inv.sgst], ['IGST', inv.igst], ['Round off', inv.roundOff]], inv.total);
  doc.font('Helvetica').fontSize(8);
  if (s.company.bankDetails) doc.text(`Bank: ${s.company.bankDetails}`);
  if (s.company.upiId) doc.text(`UPI: ${s.company.upiId}`);
  doc.text(`Terms: ${s.invoice.terms}`).text('Reverse charge: No').moveDown(2);
  doc.text(`For ${s.company.name}`, { align: 'right' }).moveDown(2).text('Authorised Signatory', { align: 'right' });
  doc.text(s.invoice.footer, 36, doc.y + 10, { align: 'center', width: 523 });
  doc.end();
}

export function creditNotePdf(res: Response, note: any, s: Settings, download: boolean) {
  const doc = start(res, note.number.replaceAll('/', '-'), download);
  header(doc, s, 'CREDIT NOTE', [['No', note.number], ['Date', isoDate(note.date)], ['Against invoice', note.invoice.number], ['Invoice date', isoDate(note.invoice.date)]], note.invoice.retailer, note.invoice.placeOfSupply);
  body(doc, note.lines, note.invoice.interState);
  totals(doc, [['Taxable value', note.taxable], ['CGST', note.cgst], ['SGST', note.sgst], ['IGST', note.igst], ['Round off', note.roundOff]], note.total);
  doc.font('Helvetica').fontSize(8).text(`Reason: ${note.reason}`).moveDown(2).text(`For ${s.company.name}`, { align: 'right' }).moveDown(2).text('Authorised Signatory', { align: 'right' });
  doc.end();
}
