import { Paperclip, Plus } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, date, money, qty, todayIso, useApi, useSession, useWarehouses } from '../lib';
import { LineEditor, linePayload, type Line } from '../products';
import { Badge, ErrorBox, FormModal, ListView, Modal, PageHeader, post, Spinner, Table, useAction, useUi, type FilterDef, billColumn, BillButtons } from '../ui';

const useWarehouseFilter = (): FilterDef => ({ name: 'warehouseId', label: 'Warehouse', type: 'select', options: useWarehouses().mine.map((w) => [w.id, w.name]) });
const range: FilterDef[] = [{ name: 'from', label: 'From', type: 'date' }, { name: 'to', label: 'To', type: 'date' }];
const Facts = ({ items }: { items: [string, React.ReactNode][] }) => (
  <div className="card mb-4 grid gap-3 p-4 sm:grid-cols-4">{items.map(([k, v]) => <div key={k}><div className="text-xs text-slate-500">{k}</div><div className="font-medium">{v}</div></div>)}</div>
);

export function PurchaseOrders() {
  const navigate = useNavigate();
  const { can } = useSession();
  const warehouse = useWarehouseFilter();
  return (
    <>
      <PageHeader title="Purchase orders">{can('purchase.manage') && <Link className="btn btn-primary" to="/purchase-orders/new"><Plus size={15} />New order</Link>}</PageHeader>
      <ListView path="/purchase-orders" onRow={(r) => navigate(`/purchase-orders/${r.id}`)}
        filters={[warehouse, { name: 'status', label: 'Status', type: 'select', options: ['DRAFT', 'APPROVED', 'PARTIALLY_RECEIVED', 'RECEIVED', 'CANCELLED'].map((s) => [s, s.replaceAll('_', ' ')]) }, ...range]}
        columns={[{ key: 'number', label: 'Order' }, { key: 'date', label: 'Date', type: 'date' }, { key: 'supplierName', label: 'Supplier' }, { key: 'warehouseName', label: 'Deliver to' }, { key: 'total', label: 'Total', type: 'money' }, { key: 'status', label: 'Status', render: (r) => <Badge value={r.status} /> }, billColumn('/purchase-orders')]} />
    </>
  );
}

export function NewPurchaseOrder() {
  const navigate = useNavigate();
  const { mine } = useWarehouses();
  const { data: suppliers } = useApi('/suppliers?status=active&pageSize=500');
  const [form, setForm] = useState({ supplierId: '', warehouseId: '', date: todayIso(), expectedDate: '', notes: '' });
  const [lines, setLines] = useState<Line[]>([]);
  const { busy, run } = useAction();
  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setForm({ ...form, [k]: e.target.value });
  const estimate = lines.reduce((a, l) => a + Number(l.qty) * Number(l.rate) * (1 + Number(l.product.gstRate) / 100), 0);
  return (
    <form onSubmit={(e) => {
      e.preventDefault();
      run(async () => {
        const po = await post('/purchase-orders', { supplierId: Number(form.supplierId), warehouseId: Number(form.warehouseId), date: form.date, expectedDate: form.expectedDate || undefined, notes: form.notes || undefined, lines: linePayload(lines) });
        navigate(`/purchase-orders/${po.id}`);
      }, 'Purchase order saved as draft');
    }}>
      <PageHeader title="New purchase order" />
      <div className="card mb-4 grid gap-3 p-4 sm:grid-cols-4">
        <label><span className="label">Supplier *</span><select className="input" required value={form.supplierId} onChange={set('supplierId')}><option value="">Select…</option>{suppliers?.rows.map((s: any) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
        <label><span className="label">Receiving warehouse *</span><select className="input" required value={form.warehouseId} onChange={set('warehouseId')}><option value="">Select…</option>{mine.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select></label>
        <label><span className="label">Order date</span><input type="date" className="input" required max={todayIso()} value={form.date} onChange={set('date')} /></label>
        <label><span className="label">Expected by</span><input type="date" className="input" value={form.expectedDate} onChange={set('expectedDate')} /></label>
        <label className="sm:col-span-4"><span className="label">Notes</span><input className="input" value={form.notes} onChange={set('notes')} /></label>
      </div>
      <div className="card p-4">
        <LineEditor mode="purchase" lines={lines} onChange={setLines} />
        <div className="mt-4 flex items-center justify-end gap-4">
          <span className="text-slate-600">Estimated total incl. GST: <b>{money(estimate)}</b></span>
          <button className="btn btn-primary" disabled={busy || !lines.length}>Save draft order</button>
        </div>
      </div>
    </form>
  );
}

export function PurchaseOrderDetail() {
  const { id } = useParams();
  const { can } = useSession();
  const { confirm } = useUi();
  const { run, busy } = useAction();
  const { data: po, error, reload } = useApi(`/purchase-orders/${id}`);
  const [receiving, setReceiving] = useState(false);
  if (error) return <ErrorBox message={error} />;
  if (!po) return <Spinner />;
  const act = async (action: 'approve' | 'cancel', message: string) => {
    if (await confirm(action === 'approve' ? 'Approve order' : 'Cancel order', message, action === 'cancel')) await run(async () => { await post(`/purchase-orders/${id}/${action}`); reload(); }, `Order ${action === 'approve' ? 'approved' : 'cancelled'}`);
  };
  return (
    <>
      <PageHeader title={`Purchase order ${po.number}`}>
        <BillButtons path={`/purchase-orders/${id}`} />
        {can('purchase.manage') && po.status === 'DRAFT' && <button className="btn btn-primary" disabled={busy} onClick={() => act('approve', 'Approve this order so goods can be received?')}>Approve</button>}
        {can('grn.create') && ['APPROVED', 'PARTIALLY_RECEIVED'].includes(po.status) && <button className="btn btn-primary" onClick={() => setReceiving(true)}>Receive goods</button>}
        {can('purchase.manage') && ['DRAFT', 'APPROVED', 'PARTIALLY_RECEIVED'].includes(po.status) && <button className="btn btn-danger" disabled={busy} onClick={() => act('cancel', 'Cancel the pending quantity on this order? Goods already received stay in stock.')}>Cancel order</button>}
      </PageHeader>
      <Facts items={[['Supplier', po.supplierName], ['Warehouse', po.warehouseName], ['Date', date(po.date)], ['Status', <Badge value={po.status} />], ['Taxable', money(po.taxable)], ['GST', money(po.tax)], ['Total', money(po.total)], ['Notes', po.notes ?? '-']]} />
      <div className="card"><Table rows={po.lines} columns={[{ key: 'productName', label: 'Product' }, { key: 'unit', label: 'Unit' }, { key: 'qty', label: 'Ordered', type: 'qty' }, { key: 'receivedQty', label: 'Accepted', type: 'qty' }, { key: 'pendingQty', label: 'Pending', type: 'qty' }, { key: 'rate', label: 'Rate', type: 'money' }, { key: 'gstRate', label: 'GST %', type: 'qty' }]} /></div>
      {po.grns.length > 0 && <div className="card mt-4"><div className="border-b p-3 font-semibold">Receipts</div><Table rows={po.grns} columns={[{ key: 'number', label: 'GRN' }, { key: 'date', label: 'Date', type: 'date' }, { key: 'supplierChallanNo', label: 'Supplier challan' }, { key: 'value', label: 'Value', type: 'money' }]} /></div>}
      {receiving && <ReceiveModal po={po} onClose={() => setReceiving(false)} onDone={reload} />}
    </>
  );
}

function ReceiveModal({ po, onClose, onDone }: { po: any; onClose: () => void; onDone: () => void }) {
  const pending = po.lines.filter((l: any) => Number(l.pendingQty) > 0);
  const [head, setHead] = useState({ date: todayIso(), supplierChallanNo: '' });
  const [rows, setRows] = useState<Record<number, any>>(Object.fromEntries(pending.map((l: any) => [l.id, { receivedQty: String(Number(l.pendingQty)), rejectedQty: '0', rejectReason: '', batchNo: '', expiryDate: '' }])));
  const { busy, run } = useAction();
  return (
    <Modal title={`Goods received against ${po.number}`} size="xl" onClose={onClose}>
      <form onSubmit={(e) => {
        e.preventDefault();
        run(async () => {
          await post('/grns', { poId: po.id, date: head.date, supplierChallanNo: head.supplierChallanNo || undefined, lines: pending.map((l: any) => { const r = rows[l.id]; return { poLineId: l.id, receivedQty: Number(r.receivedQty || 0), rejectedQty: Number(r.rejectedQty || 0), rejectReason: r.rejectReason || undefined, batchNo: r.batchNo || undefined, expiryDate: r.expiryDate || undefined }; }) });
          onDone(); onClose();
        }, 'Goods received and stock updated');
      }}>
        <div className="mb-3 grid gap-3 sm:grid-cols-4">
          <label><span className="label">Receipt date</span><input type="date" className="input" required max={todayIso()} value={head.date} onChange={(e) => setHead({ ...head, date: e.target.value })} /></label>
          <label><span className="label">Supplier challan no.</span><input className="input" value={head.supplierChallanNo} onChange={(e) => setHead({ ...head, supplierChallanNo: e.target.value })} /></label>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead><tr className="border-b text-left text-xs text-slate-500 uppercase"><th className="py-1">Product</th><th>Pending</th><th>Received</th><th>Rejected</th><th>Rejection reason</th><th>Batch</th><th>Expiry</th></tr></thead>
            <tbody>{pending.map((l: any) => {
              const input = (k: string, type: string, required = false, width = 'w-24') => <input className={`input ${width}`} type={type} step="any" min={type === 'number' ? 0 : undefined} required={required} aria-label={`${k} ${l.productName}`} value={rows[l.id][k]} onChange={(e) => setRows({ ...rows, [l.id]: { ...rows[l.id], [k]: e.target.value } })} />;
              const receiving = Number(rows[l.id].receivedQty) > 0;
              return (
                <tr key={l.id} className="border-b border-slate-100">
                  <td className="py-1.5 pr-2">{l.productName}</td><td className="pr-2">{qty(l.pendingQty)} {l.unit}</td>
                  <td className="pr-2">{input('receivedQty', 'number')}</td><td className="pr-2">{input('rejectedQty', 'number')}</td>
                  <td className="pr-2">{input('rejectReason', 'text', Number(rows[l.id].rejectedQty) > 0, 'w-40')}</td>
                  <td className="pr-2">{input('batchNo', 'text', receiving && l.trackBatch)}</td><td>{input('expiryDate', 'date', receiving && l.trackExpiry, 'w-36')}</td>
                </tr>
              );
            })}</tbody>
          </table>
        </div>
        <p className="mt-2 text-xs text-slate-500">Only accepted quantity (received minus rejected) is added to stock.</p>
        <div className="mt-4 flex justify-end gap-2"><button type="button" className="btn" onClick={onClose}>Cancel</button><button className="btn btn-primary" disabled={busy}>Confirm receipt</button></div>
      </form>
    </Modal>
  );
}

export function Grns() {
  const { can } = useSession();
  const warehouse = useWarehouseFilter();
  const navigate = useNavigate();
  const [billing, setBilling] = useState<any>(null);
  return (
    <>
      <PageHeader title="Goods received notes" />
      <ListView path="/grns" filters={[warehouse, ...range]} onRow={(r) => navigate(`/purchase-orders/${r.poId}`)} columns={[
        { key: 'number', label: 'GRN' }, { key: 'date', label: 'Date', type: 'date' }, { key: 'order', label: 'Order', render: (r) => r.po.number }, { key: 'supplierName', label: 'Supplier' }, { key: 'warehouseName', label: 'Warehouse' }, { key: 'value', label: 'Value', type: 'money' },
        { key: 'invoice', label: 'Supplier invoice', render: (r) => r.invoice ? r.invoice.number : can('purchaseinvoice.create') ? <button className="btn btn-sm" onClick={(e) => { e.stopPropagation(); setBilling(r); }}>Record invoice</button> : 'Pending' },
      ]} />
      {billing && (
        <FormModal title={`Supplier invoice for ${billing.number}`} initial={{ date: todayIso() }} onClose={() => setBilling(null)} success="Supplier invoice recorded"
          fields={[{ name: 'supplierInvoiceNo', label: "Supplier's invoice number", required: true }, { name: 'date', label: 'Invoice date', type: 'date', required: true }, { name: 'dueDate', label: 'Due date', type: 'date', hint: "Blank uses the supplier's payment terms" },
            { name: 'taxable', label: 'Taxable amount on bill', type: 'number', hint: `Blank computes it from the GRN (${money(billing.value)})` }, { name: 'tax', label: 'GST amount on bill', type: 'number', hint: 'Blank computes it from product rates' }]}
          onSubmit={async (v) => { const inv = await post('/purchase-invoices', { grnId: billing.id, supplierInvoiceNo: v.supplierInvoiceNo, date: v.date, dueDate: v.dueDate || undefined, taxable: v.taxable ? Number(v.taxable) : undefined, tax: v.tax ? Number(v.tax) : undefined }); navigate(`/purchase-invoices/${inv.id}`); }} />
      )}
    </>
  );
}

export function PurchaseInvoices() {
  const navigate = useNavigate();
  const warehouse = useWarehouseFilter();
  return (
    <>
      <PageHeader title="Supplier invoices" />
      <ListView path="/purchase-invoices" filters={[warehouse, ...range]} onRow={(r) => navigate(`/purchase-invoices/${r.id}`)} columns={[
        { key: 'number', label: 'Number' }, { key: 'supplierInvoiceNo', label: 'Supplier ref' }, { key: 'date', label: 'Date', type: 'date' }, { key: 'supplierName', label: 'Supplier' }, { key: 'dueDate', label: 'Due', type: 'date' },
        { key: 'total', label: 'Total', type: 'money' }, { key: 'paid', label: 'Paid', type: 'money' }, { key: 'returned', label: 'Returned', type: 'money' }, { key: 'outstanding', label: 'Outstanding', type: 'money' }, billColumn('/purchase-invoices'),
      ]} />
    </>
  );
}

export function PurchaseInvoiceDetail() {
  const { id } = useParams();
  const { can } = useSession();
  const { run, busy } = useAction();
  const { data: inv, error, reload } = useApi(`/purchase-invoices/${id}`);
  const [returning, setReturning] = useState(false);
  if (error) return <ErrorBox message={error} />;
  if (!inv) return <Spinner />;
  const upload = (file?: File) => file && run(async () => { const form = new FormData(); form.append('file', file); await api(`/purchase-invoices/${id}/attachment`, { form }); reload(); }, 'File attached');
  return (
    <>
      <PageHeader title={`Supplier invoice ${inv.number}`}>
        <BillButtons path={`/purchase-invoices/${id}`} />
        {can('payment.pay') && Number(inv.outstanding) > 0 && <Link className="btn btn-primary" to={`/payments?supplierId=${inv.supplierId}`}>Pay supplier</Link>}
        {can('purchasereturn.create') && <button className="btn" onClick={() => setReturning(true)}>Return goods</button>}
        {can('purchaseinvoice.create') && <label className="btn cursor-pointer"><Paperclip size={14} />Attach bill<input type="file" className="hidden" accept=".pdf,.png,.jpg,.jpeg" disabled={busy} onChange={(e) => upload(e.target.files?.[0])} /></label>}
      </PageHeader>
      <Facts items={[['Supplier', inv.supplierName], ["Supplier's ref", inv.supplierInvoiceNo], ['Date', date(inv.date)], ['Due', date(inv.dueDate)], ['Taxable', money(inv.taxable)], ['CGST + SGST', money(Number(inv.cgst) + Number(inv.sgst))], ['IGST', money(inv.igst)], ['Total', money(inv.total)], ['Paid', money(inv.paid)], ['Returned', money(inv.returned)], ['Outstanding', money(inv.outstanding)], ['Warehouse', inv.warehouseName]]} />
      {inv.attachments.length > 0 && <div className="card mb-4 p-3">{inv.attachments.map((a: any) => <a key={a.id} className="mr-4 text-indigo-600 underline" href={`/api/attachments/${a.id}`}>{a.originalName}</a>)}</div>}
      <div className="card"><div className="border-b p-3 font-semibold">Goods on this invoice</div><Table rows={inv.lines} columns={[{ key: 'productName', label: 'Product' }, { key: 'batchNo', label: 'Batch' }, { key: 'unit', label: 'Unit' }, { key: 'acceptedQty', label: 'Accepted', type: 'qty' }, { key: 'rejectedQty', label: 'Rejected', type: 'qty' }, { key: 'returnedQty', label: 'Returned', type: 'qty' }, { key: 'rate', label: 'Rate', type: 'money' }]} /></div>
      {inv.allocations.filter((a: any) => Number(a.amount) > 0).length > 0 && <div className="card mt-4"><div className="border-b p-3 font-semibold">Payments</div><Table rows={inv.allocations.filter((a: any) => Number(a.amount) > 0)} columns={[{ key: 'n', label: 'Voucher', render: (a) => a.payment.number }, { key: 'd', label: 'Date', render: (a) => date(a.payment.date) }, { key: 'm', label: 'Method', render: (a) => a.payment.method }, { key: 'amount', label: 'Amount', type: 'money' }]} /></div>}
      {returning && (
        <FormModal title="Return goods to supplier" initial={{ date: todayIso(), qty: {} }} submitLabel="Create return" success="Purchase return recorded" size="lg" onClose={() => setReturning(false)}
          fields={[{ name: 'date', label: 'Return date', type: 'date', required: true }, { name: 'reason', label: 'Reason', required: true }]}
          onSubmit={async (v) => { await post('/purchase-returns', { invoiceId: inv.id, date: v.date, reason: v.reason, lines: Object.entries(v.qty).map(([k, q]) => ({ grnLineId: Number(k), qty: Number(q || 0) })) }); reload(); }}>
          {(v, set) => <div className="mt-3">{inv.lines.map((l: any) => { const max = Number(l.acceptedQty) - Number(l.returnedQty); return (
            <label key={l.id} className="mb-2 flex items-center justify-between gap-3"><span>{l.productName} <span className="text-xs text-slate-400">up to {qty(max)} {l.unit}</span></span>
              <input className="input w-28" type="number" min="0" max={max} step="any" value={v.qty[l.id] ?? ''} onChange={(e) => set('qty', { ...v.qty, [l.id]: e.target.value })} /></label>
          ); })}</div>}
        </FormModal>
      )}
    </>
  );
}

export function PurchaseReturns() {
  const warehouse = useWarehouseFilter();
  const navigate = useNavigate();
  return (
    <>
      <PageHeader title="Purchase returns" />
      <ListView path="/purchase-returns" filters={[warehouse, ...range]} onRow={(r) => navigate(`/purchase-invoices/${r.invoiceId}`)} columns={[
        { key: 'number', label: 'Return' }, { key: 'date', label: 'Date', type: 'date' }, { key: 'invoice', label: 'Against', render: (r) => r.invoice.number }, { key: 'supplierName', label: 'Supplier' }, { key: 'reason', label: 'Reason' }, { key: 'total', label: 'Value', type: 'money' }, billColumn('/purchase-returns'),
      ]} />
    </>
  );
}
