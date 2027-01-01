import ExcelJS from 'exceljs';
import type { Response } from 'express';
import PDFDocument from 'pdfkit';
import { isoDate } from '../lib/common.js';
import type { Column, ReportResult } from './definitions.js';

const value = (v: any, c: Column) => (v === null || v === undefined || v === '' ? '' : c.type === 'date' ? isoDate(v) : c.type === 'money' || c.type === 'qty' ? Number(v) : String(v));
// Spreadsheet programs run text that starts with these characters as formulas.
const safe = (v: any) => (typeof v === 'string' && /^[=+\-@\t\r]/.test(v) ? `'${v}` : v);
const format = (v: any, c: Column) => {
  const x = value(v, c);
  return typeof x === 'number' ? x.toLocaleString('en-IN', c.type === 'money' ? { minimumFractionDigits: 2, maximumFractionDigits: 2 } : { maximumFractionDigits: 3 }) : x;
};

export async function toExcel(res: Response, name: string, title: string, subtitle: string, r: ReportResult) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(title.slice(0, 31).replace(/[*?:\\/[\]]/g, ' '), { views: [{ state: 'frozen', ySplit: 3 }] });
  ws.addRow([title]).font = { bold: true, size: 14 };
  ws.addRow([subtitle]);
  ws.addRow(r.columns.map((c) => c.label)).font = { bold: true };
  for (const row of r.rows) ws.addRow(r.columns.map((c) => safe(value(row[c.key], c))));
  if (r.totals && r.rows.length) ws.addRow(r.columns.map((c, i) => (r.totals![c.key] !== undefined ? Number(r.totals![c.key]) : i === 0 ? 'Total' : ''))).font = { bold: true };
  r.columns.forEach((c, i) => {
    const col = ws.getColumn(i + 1);
    col.width = c.type === 'text' ? 28 : 16;
    if (c.type === 'money') col.numFmt = '#,##,##0.00';
  });
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${name}.xlsx"`);
  await wb.xlsx.write(res);
  res.end();
}

export function toPdf(res: Response, name: string, title: string, subtitle: string, r: ReportResult) {
  const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 30 });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${name}.pdf"`);
  doc.pipe(res);
  const width = doc.page.width - 60;
  const weights = r.columns.map((c) => (c.type === 'text' ? 1.8 : c.type === 'money' ? 1.2 : 1));
  const total = weights.reduce((a, b) => a + b, 0);
  const widths = weights.map((w) => (w / total) * width);
  const size = r.columns.length > 9 ? 7 : 8;
  doc.font('Helvetica-Bold').fontSize(13).text(title).font('Helvetica').fontSize(8).text(subtitle).moveDown(0.6);
  const draw = (cells: string[], bold: boolean) => {
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(size);
    const height = Math.max(...cells.map((c, i) => doc.heightOfString(c || ' ', { width: widths[i] - 5 }))) + 4;
    if (doc.y + height > doc.page.height - 40) { doc.addPage(); if (!bold) { draw(r.columns.map((c) => c.label), true); doc.font('Helvetica'); } }
    const y = doc.y;
    let x = 30;
    cells.forEach((c, i) => { doc.text(c, x + 2, y + 2, { width: widths[i] - 5, align: r.columns[i].type === 'money' || r.columns[i].type === 'qty' ? 'right' : 'left' }); x += widths[i]; });
    doc.moveTo(30, y + height).lineTo(30 + width, y + height).lineWidth(bold ? 0.9 : 0.3).strokeColor('#999').stroke();
    doc.y = y + height;
  };
  draw(r.columns.map((c) => c.label), true);
  // The built-in PDF fonts have no rupee glyph.
  for (const row of r.rows) draw(r.columns.map((c) => String(format(row[c.key], c)).replaceAll('₹', 'Rs.')), false);
  if (!r.rows.length) doc.text('No records for the selected filters.', 30, doc.y + 6);
  else if (r.totals) draw(r.columns.map((c, i) => (r.totals![c.key] !== undefined ? String(format(r.totals![c.key], c)) : i === 0 ? 'Total' : '')), true);
  doc.end();
}
