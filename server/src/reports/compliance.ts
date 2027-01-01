// Payload builders for the e-invoice (INV-01) and e-way bill portals. Submission is not performed here.
import type { Settings } from '../lib/common.js';
import { bad } from '../lib/errors.js';

const n = (v: any) => Number(v);
const dmy = (d: Date) => d.toISOString().slice(0, 10).split('-').reverse().join('/');
const pin = (s: string) => Number(s.match(/\b[1-9]\d{5}\b/)?.[0] ?? 0);
const UQC: Record<string, string> = { KG: 'KGS', G: 'GMS', L: 'LTR', ML: 'MLT', PCS: 'PCS', PKT: 'PAC', BOX: 'BOX', CTN: 'CTN', BAG: 'BAG', TIN: 'TIN', BTL: 'BTL', NOS: 'NOS' };

export function eInvoicePayload(inv: any, s: Settings) {
  if (!s.company.gstin) throw bad('Enter the company GSTIN under Settings first.');
  if (!inv.retailer.gstin) throw bad('E-invoicing applies to registered (B2B) buyers; this retailer has no GSTIN.');
  const party = (gstin: string, name: string, address: string, city: string | null, state: string) => ({ Gstin: gstin, LglNm: name, Addr1: address.slice(0, 100), Loc: city || address.slice(0, 50), Pin: pin(address), Stcd: state });
  return {
    Version: '1.1', TranDtls: { TaxSch: 'GST', SupTyp: 'B2B' },
    DocDtls: { Typ: inv.docType === 'DEBIT_NOTE' ? 'DBN' : 'INV', No: inv.number, Dt: dmy(inv.date) },
    SellerDtls: party(s.company.gstin, s.company.name, s.company.address, s.company.city, s.company.stateCode),
    BuyerDtls: { ...party(inv.retailer.gstin, inv.retailer.shopName, inv.retailer.address, inv.retailer.city, inv.retailer.stateCode), Pos: inv.placeOfSupply },
    ItemList: inv.lines.map((l: any, i: number) => ({
      SlNo: String(i + 1), PrdDesc: l.description, IsServc: 'N', HsnCd: l.hsn, Qty: n(l.qty), Unit: UQC[l.unit] ?? 'OTH',
      UnitPrice: Number((n(l.taxable) / n(l.qty)).toFixed(3)), TotAmt: n(l.taxable), AssAmt: n(l.taxable), GstRt: n(l.gstRate), CgstAmt: n(l.cgst), SgstAmt: n(l.sgst), IgstAmt: n(l.igst), TotItemVal: n(l.total),
    })),
    ValDtls: { AssVal: n(inv.taxable), CgstVal: n(inv.cgst), SgstVal: n(inv.sgst), IgstVal: n(inv.igst), RndOffAmt: n(inv.roundOff), TotInvVal: n(inv.total) },
  };
}

export function eWayBillPayload(inv: any, s: Settings) {
  return {
    required: n(inv.total) > s.gst.eWayBillThreshold, threshold: s.gst.eWayBillThreshold,
    supplyType: 'O', subSupplyType: '1', docType: 'INV', docNo: inv.number, docDate: dmy(inv.date),
    fromGstin: s.company.gstin, fromTrdName: s.company.name, fromAddr1: inv.warehouse.address, fromPincode: pin(inv.warehouse.address), fromStateCode: Number(inv.warehouse.stateCode),
    toGstin: inv.retailer.gstin || 'URP', toTrdName: inv.retailer.shopName, toAddr1: inv.retailer.address, toPincode: pin(inv.retailer.address), toStateCode: Number(inv.retailer.stateCode),
    totalValue: n(inv.taxable), cgstValue: n(inv.cgst), sgstValue: n(inv.sgst), igstValue: n(inv.igst), totInvValue: n(inv.total),
    transMode: '1', vehicleNo: inv.vehicleNo ?? '',
    itemList: inv.lines.map((l: any) => ({ productName: l.description, hsnCode: Number(l.hsn || 0), quantity: n(l.qty), qtyUnit: UQC[l.unit] ?? 'OTH', taxableAmount: n(l.taxable), taxRate: n(l.gstRate) })),
  };
}
