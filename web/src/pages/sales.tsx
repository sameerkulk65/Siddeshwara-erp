import { FileJson } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, date, money, qty, todayIso, useApi, useSession, useVehicleNumbers, useWarehouses } from '../lib';
import { LineEditor, linePayload, type Line } from '../products';
import { Badge, ErrorBox, FormModal, ListView, Modal, PageHeader, post, Spinner, Table, useAction, useUi, type FilterDef, billColumn, BillButtons } from '../ui';

export const METHODS: [string, string][] = [['CASH', 'Cash'], ['UPI', 'UPI'], ['BANK', 'Bank transfer'], ['NEFT', 'NEFT'], ['RTGS', 'RTGS'], ['CHEQUE', 'Cheque']];
const range: FilterDef[] = [{ name: 'from', label: 'From', type: 'date' }, { name: 'to', label: 'To', type: 'date' }];
const useWarehouseFilter = (): FilterDef => ({ name: 'warehouseId', label: 'Warehouse', type: 'select', options: useWarehouses().mine.map((w) => [w.id, w.name]) });

export function NewSale() {
  const vehicleNumbers = useVehicleNumbers();
  const navigate = useNavigate();
  const { can } = useSession();
  const { mine } = useWarehouses();
  const { data: retailers } = useApi('/retailers?status=active&pageSize=500');
  const { data: settings } = useApi('/admin/settings');
  const blank = { retailerId: '', warehouseId: '', date: todayIso(), paymentType: 'CREDIT', inclusive: false, method: 'CASH', reference: '', override: false, notes: '', vehicleNo: '' };
  const [form, setForm] = useState(blank);
  const [lines, setLines] = useState<Line[]>([]);
  const [preview, setPreview] = useState<any>(null);
  const [previewError, setPreviewError] = useState('');
  const { busy, run } = useAction();
  const set = (patch: Partial<typeof blank>) => setForm((f) => ({ ...f, ...patch }));
  useEffect(() => { if (settings) set({ inclusive: settings.invoice.priceInclusive }); }, [settings]);
  useEffect(() => { if (mine.length === 1 && !form.warehouseId) set({ warehouseId: String(mine[0].id) }); }, [mine.length]);

  const body = { retailerId: Number(form.retailerId), warehouseId: Number(form.warehouseId), priceInclusive: form.inclusive, lines: linePayload(lines) };
  const ready = !!form.retailerId && !!form.warehouseId && lines.length > 0 && lines.every((l) => Number(l.qty) > 0);
  // The server prices the invoice, so what is shown is exactly what will be saved.
  const key = ready ? JSON.stringify(body) : '';
  useEffect(() => {
    if (!key) { setPreview(null); setPreviewError(''); return; }
    let live = true;
    const t = setTimeout(() => api('/sales/preview', { body: JSON.parse(key) })
      .then((p) => { if (live) { setPreview(p); setPreviewError(''); } })
      .catch((e) => { if (live) { setPreview(null); setPreviewError(e.message); } }), 250);
    return () => { live = false; clearTimeout(t); };
  }, [key]);

  const exposure = preview ? Number(preview.outstanding) + (form.paymentType === 'CREDIT' ? Number(preview.total) : 0) : 0;
  const over = preview && form.paymentType === 'CREDIT' && exposure > Number(preview.creditLimit);
  const save = (e: React.FormEvent) => {
    e.preventDefault();
    run(async () => {
      const inv = await post('/sales', { ...body, date: form.date, paymentType: form.paymentType, overrideCredit: form.override, notes: form.notes || undefined, vehicleNo: form.vehicleNo || undefined, payment: form.paymentType === 'CASH' ? { method: form.method, reference: form.reference || undefined } : undefined });
      navigate(`/sales/${inv.id}`);
    }, 'Invoice created');
  };
  return (
    <form onSubmit={save}>
      <PageHeader title="New sales invoice" />
      <div className="card mb-4 grid gap-3 p-4 sm:grid-cols-4">
        <label><span className="label">Retailer *</span><select className="input" required value={form.retailerId} onChange={(e) => { set({ retailerId: e.target.value }); setLines((ls) => ls.map((l) => ({ ...l, rate: '' }))); }}><option value="">Select…</option>{retailers?.rows.map((r: any) => <option key={r.id} value={r.id}>{r.shopName}</option>)}</select></label>
        <label><span className="label">Warehouse *</span><select className="input" required value={form.warehouseId} onChange={(e) => { set({ warehouseId: e.target.value }); setLines([]); }}><option value="">Select…</option>{mine.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select></label>
        <label><span className="label">Invoice date</span><input type="date" className="input" required max={todayIso()} value={form.date} onChange={(e) => set({ date: e.target.value })} /></label>
        <label><span className="label">Sale type</span><select className="input" value={form.paymentType} onChange={(e) => set({ paymentType: e.target.value })}><option value="CREDIT">Credit</option><option value="CASH">Cash (paid now)</option></select></label>
        {form.paymentType === 'CASH' && <>
          <label><span className="label">Paid by</span><select className="input" value={form.method} onChange={(e) => set({ method: e.target.value })}>{METHODS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
          {form.method !== 'CASH' && <label><span className="label">Reference *</span><input className="input" required value={form.reference} onChange={(e) => set({ reference: e.target.value })} /></label>}
        </>}
        <label><span className="label">Vehicle number</span><input className="input" list="own-vehicles" value={form.vehicleNo} onChange={(e) => set({ vehicleNo: e.target.value })} /><datalist id="own-vehicles">{vehicleNumbers.map((n) => <option key={n} value={n} />)}</datalist></label>
        <label><span className="label">Notes</span><input className="input" value={form.notes} onChange={(e) => set({ notes: e.target.value })} /></label>
        <label className="flex items-center gap-2 self-end py-1.5"><input type="checkbox" checked={form.inclusive} onChange={(e) => { set({ inclusive: e.target.checked }); setLines((ls) => ls.map((l) => ({ ...l, rate: '' }))); }} />Rates include GST</label>
      </div>
      <div className="grid gap-4 xl:grid-cols-[1fr_20rem]">
        <div className="card min-w-0 p-4">
          {form.retailerId && form.warehouseId
            ? <LineEditor mode="sale" showStock warehouseId={form.warehouseId} retailerId={form.retailerId} lines={lines} onChange={setLines} amounts={preview?.lines} />
            : <p className="py-6 text-center text-slate-400">Select the retailer and warehouse first.</p>}
        </div>
        <aside className="card h-fit p-4">
          <h2 className="mb-2 font-semibold">Summary</h2>
          {previewError && <p className="mb-2 text-red-600">{previewError}</p>}
          {preview ? (
            <dl className="space-y-1">
              {([['Taxable value', preview.taxable], ['Discount', preview.discount], ...(preview.interState ? [['IGST', preview.igst]] : [['CGST', preview.cgst], ['SGST', preview.sgst]]), ['Round off', preview.roundOff]] as [string, string][]).map(([k, v]) => <div key={k} className="flex justify-between"><dt className="text-slate-500">{k}</dt><dd className="tabular-nums">{money(v)}</dd></div>)}
              <div className="flex justify-between border-t pt-2 text-lg font-semibold"><dt>Total</dt><dd>{money(preview.total)}</dd></div>
              <div className="pt-2 text-xs text-slate-500">{preview.interState ? 'Inter-state supply (IGST)' : 'Intra-state supply (CGST + SGST)'}<br />Outstanding {money(preview.outstanding)} of limit {money(preview.creditLimit)}</div>
            </dl>
          ) : <p className="text-slate-400">Totals appear as you add products.</p>}
          {over && <div className="mt-3 rounded-md bg-amber-50 p-2 text-amber-800">This sale takes the retailer over the credit limit.
            {can('sales.override_credit') && <label className="mt-1 flex items-center gap-2"><input type="checkbox" checked={form.override} onChange={(e) => set({ override: e.target.checked })} />Approve anyway</label>}
          </div>}
          <button className="btn btn-primary mt-4 w-full" disabled={busy || !preview || (over && !form.override)}>Create invoice</button>
        </aside>
      </div>
    </form>
  );
}

export function SalesHistory() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const warehouse = useWarehouseFilter();
  const retailerId = params.get('retailerId');
  return (
    <>
      <PageHeader title="Sales invoices" />
      <ListView path="/sales" initial={retailerId ? { retailerId } : {}} filters={[warehouse, ...range]} onRow={(r) => navigate(`/sales/${r.id}`)} columns={[
        { key: 'number', label: 'Invoice' }, { key: 'date', label: 'Date', type: 'date' }, { key: 'retailerName', label: 'Retailer' }, { key: 'warehouseName', label: 'Warehouse' }, { key: 'paymentType', label: 'Type', render: (r) => <Badge value={r.docType === 'DEBIT_NOTE' ? 'Debit note' : r.paymentType} /> },
        { key: 'total', label: 'Total', type: 'money' }, { key: 'paid', label: 'Paid', type: 'money' }, { key: 'credited', label: 'Credited', type: 'money' }, { key: 'balance', label: 'Balance', type: 'money' }, billColumn('/sales'),
      ]} />
    </>
  );
}

export function InvoiceDetail() {
  const { id } = useParams();
  const { can } = useSession();
  const { toast } = useUi();
  const { data: inv, error, reload } = useApi(`/sales/${id}`);
  const [modal, setModal] = useState<'' | 'credit' | 'debit' | 'deliver' | 'compliance'>('');
  const [payload, setPayload] = useState<{ title: string; data: any } | null>(null);
  const deliverable = useApi(modal === 'deliver' ? `/deliveries/deliverable/${id}` : null);
  const { data: settings } = useApi('/admin/settings');
  if (error) return <ErrorBox message={error} />;
  if (!inv) return <Spinner />;
  const isInvoice = inv.docType === 'INVOICE';
  const show = (kind: 'einvoice' | 'ewaybill', title: string) => api(`/sales/${id}/${kind}`).then((data) => setPayload({ title, data })).catch((e) => toast(e.message, false));
  return (
    <>
      <PageHeader title={`${isInvoice ? 'Invoice' : 'Debit note'} ${inv.number}`}>
        <a className="btn" href={`/api/sales/${id}/pdf`} target="_blank" rel="noreferrer">View PDF</a>
        <BillButtons path={`/sales/${id}`} />
        {isInvoice && can('delivery.manage') && <button className="btn" onClick={() => setModal('deliver')}>Create challan</button>}
        {isInvoice && can('sales.return') && <><button className="btn" onClick={() => setModal('credit')}>Credit note / return</button><button className="btn" onClick={() => setModal('debit')}>Debit note</button></>}
        {can('payment.receive') && Number(inv.balance) > 0 && <Link className="btn btn-primary" to={`/payments?retailerId=${inv.retailerId}`}>Receive payment</Link>}
      </PageHeader>
      <div className="card mb-4 grid gap-3 p-4 sm:grid-cols-4">
        {([['Retailer', inv.retailer.shopName], ['GSTIN', inv.retailer.gstin ?? 'Unregistered'], ['Warehouse', inv.warehouse.name], ['Date', date(inv.date)], ['Due', date(inv.dueDate)], ['Taxable', money(inv.taxable)], ['CGST + SGST', money(Number(inv.cgst) + Number(inv.sgst))], ['IGST', money(inv.igst)], ['Total', money(inv.total)], ['Paid', money(inv.paid)], ['Credited', money(inv.credited)], ['Outstanding', money(inv.balance)]] as [string, string][])
          .map(([k, v]) => <div key={k}><div className="text-xs text-slate-500">{k}</div><div className="font-medium">{v}</div></div>)}
      </div>
      <div className="card"><Table rows={inv.lines} columns={[{ key: 'description', label: 'Item' }, { key: 'hsn', label: 'HSN' }, { key: 'qty', label: 'Qty', type: 'qty' }, { key: 'unit', label: 'Unit' }, { key: 'rate', label: 'Rate', type: 'money' }, { key: 'discountPct', label: 'Disc %', type: 'qty' }, { key: 'gstRate', label: 'GST %', type: 'qty' }, { key: 'taxable', label: 'Taxable', type: 'money' }, { key: 'total', label: 'Amount', type: 'money' }, { key: 'returnedQty', label: 'Returned', type: 'qty' }, { key: 'deliveredQty', label: 'Delivered', type: 'qty' }]} /></div>

      <div className="mt-4 grid gap-4 xl:grid-cols-3">
        <div className="card"><div className="border-b p-3 font-semibold">Payments</div><Table rows={inv.allocations} empty="No payments yet." columns={[{ key: 'n', label: 'Receipt', render: (a) => a.payment.number }, { key: 'm', label: 'Method', render: (a) => a.payment.method }, { key: 'amount', label: 'Amount', type: 'money' }]} /></div>
        <div className="card"><div className="border-b p-3 font-semibold">Credit notes</div><Table rows={inv.creditNotes} empty="None." columns={[{ key: 'number', label: 'Number', render: (n) => <a className="text-indigo-600 underline" href={`/api/credit-notes/${n.id}/pdf`} target="_blank" rel="noreferrer">{n.number}</a> }, { key: 'total', label: 'Value', type: 'money' }]} /></div>
        <div className="card"><div className="border-b p-3 font-semibold">Delivery challans</div><Table rows={inv.deliveries} empty="None." columns={[{ key: 'number', label: 'Challan' }, { key: 'date', label: 'Date', type: 'date' }, { key: 'status', label: 'Status', render: (d) => <Badge value={d.status} /> }, billColumn('/deliveries')]} /></div>
      </div>

      <div className="card mt-4 flex flex-wrap items-center gap-3 p-3">
        <span className="font-semibold">GST compliance</span>
        <span className="text-slate-500">IRN: {inv.irn ?? 'not recorded'} · E-way bill: {inv.ewayBillNo ?? 'not recorded'}{settings && Number(inv.total) > settings.gst.eWayBillThreshold && !inv.ewayBillNo && <b className="ml-2 text-amber-700">Above the e-way bill threshold</b>}</span>
        <span className="ml-auto flex gap-2">
          {settings?.gst.eInvoiceEnabled && <button className="btn btn-sm" onClick={() => show('einvoice', 'e-Invoice payload')}><FileJson size={13} />e-Invoice JSON</button>}
          <button className="btn btn-sm" onClick={() => show('ewaybill', 'E-way bill payload')}><FileJson size={13} />E-way bill JSON</button>
          {can('sales.create') && <button className="btn btn-sm" onClick={() => setModal('compliance')}>Record numbers</button>}
        </span>
      </div>

      {payload && (
        <Modal title={payload.title} size="lg" onClose={() => setPayload(null)}>
          <pre className="max-h-96 overflow-auto rounded bg-slate-900 p-3 text-xs text-slate-100">{JSON.stringify(payload.data, null, 2)}</pre>
          <div className="mt-3 flex justify-end"><a className="btn btn-primary" download={`${inv.number.replaceAll('/', '-')}.json`} href={`data:application/json;charset=utf-8,${encodeURIComponent(JSON.stringify(payload.data, null, 2))}`}>Download JSON</a></div>
        </Modal>
      )}
      {modal === 'compliance' && <FormModal title="Record portal numbers" initial={inv} onClose={() => setModal('')} fields={[{ name: 'irn', label: 'IRN', wide: true }, { name: 'ackNo', label: 'Acknowledgement no.' }, { name: 'ewayBillNo', label: 'E-way bill no.' }, { name: 'vehicleNo', label: 'Vehicle no.' }]}
        onSubmit={async (v) => { await api(`/sales/${id}/compliance`, { method: 'PATCH', body: { irn: v.irn || null, ackNo: v.ackNo || null, ewayBillNo: v.ewayBillNo || null, vehicleNo: v.vehicleNo || null } }); reload(); }} />}
      {modal === 'debit' && <FormModal title="Debit note (extra charge)" initial={{ date: todayIso(), gstRate: 0 }} success="Debit note created" onClose={() => setModal('')}
        fields={[{ name: 'date', label: 'Date', type: 'date', required: true }, { name: 'reason', label: 'Reason', required: true }, { name: 'amount', label: 'Amount excl. GST', type: 'number', required: true }, { name: 'gstRate', label: 'GST %', type: 'select', options: (settings?.gst.rates ?? []).map((r: number) => [r, `${r}%`]), required: true }]}
        onSubmit={async (v) => { await post(`/sales/${id}/debit-note`, { date: v.date, reason: v.reason, amount: Number(v.amount), gstRate: Number(v.gstRate) }); reload(); }} />}
      {modal === 'credit' && (
        <FormModal title="Credit note" size="lg" initial={{ date: todayIso(), lines: {} }} submitLabel="Create credit note" success="Credit note created" onClose={() => setModal('')}
          fields={[{ name: 'date', label: 'Date', type: 'date', required: true }, { name: 'reason', label: 'Reason', required: true }]}
          onSubmit={async (v) => {
            const returned = Object.entries(v.lines as Record<string, any>).filter(([, l]) => Number(l.qty) > 0).map(([k, l]) => ({ salesLineId: Number(k), qty: Number(l.qty), restock: l.restock ?? 'GOOD' }));
            await post('/credit-notes', { invoiceId: inv.id, date: v.date, reason: v.reason, ...(returned.length ? { lines: returned } : { amount: Number(v.amount || 0), gstRate: Number(v.gstRate || 0) }) });
            reload();
          }}>
          {(v, set) => (
            <div className="mt-4">
              <div className="label">Goods returned</div>
              {inv.lines.map((l: any) => {
                const max = Number(l.qty) - Number(l.returnedQty);
                const row = v.lines[l.id] ?? {};
                const update = (patch: object) => set('lines', { ...v.lines, [l.id]: { ...row, ...patch } });
                return (
                  <div key={l.id} className="mb-2 flex items-center gap-2">
                    <span className="flex-1">{l.description} <span className="text-xs text-slate-400">up to {qty(max)} {l.unit}</span></span>
                    <input className="input w-24" type="number" min="0" max={max} step="any" aria-label={`Return quantity ${l.description}`} value={row.qty ?? ''} onChange={(e) => update({ qty: e.target.value })} />
                    <select className="input w-36" aria-label="Condition" value={row.restock ?? 'GOOD'} onChange={(e) => update({ restock: e.target.value })}><option value="GOOD">Saleable</option><option value="DAMAGED">Damaged</option></select>
                  </div>
                );
              })}
              <div className="label mt-3">Or a value-only credit (rate difference), used when no quantity is entered</div>
              <div className="flex gap-2">
                <input className="input w-40" type="number" min="0" step="any" placeholder="Amount excl. GST" aria-label="Credit amount" value={v.amount ?? ''} onChange={(e) => set('amount', e.target.value)} />
                <select className="input w-32" aria-label="GST rate" value={v.gstRate ?? ''} onChange={(e) => set('gstRate', e.target.value)}><option value="">GST %</option>{settings?.gst.rates.map((r: number) => <option key={r} value={r}>{r}%</option>)}</select>
              </div>
            </div>
          )}
        </FormModal>
      )}
      {modal === 'deliver' && deliverable.data && (
        <FormModal title="Delivery challan" initial={{ date: todayIso(), ...Object.fromEntries(deliverable.data.map((l: any) => [`q${l.salesLineId}`, Number(l.pending)])) }} success="Challan created" onClose={() => setModal('')}
          fields={[{ name: 'date', label: 'Date', type: 'date', required: true }, { name: 'notes', label: 'Notes' }, ...deliverable.data.map((l: any) => ({ name: `q${l.salesLineId}`, label: `${l.description}: ${qty(l.pending)} ${l.unit} pending`, type: 'number' as const, wide: true }))]}
          onSubmit={async (v) => { await post('/deliveries', { invoiceId: inv.id, date: v.date, notes: v.notes || undefined, lines: deliverable.data.map((l: any) => ({ salesLineId: l.salesLineId, qty: Number(v[`q${l.salesLineId}`] || 0) })) }); reload(); }} />
      )}
    </>
  );
}

export function CreditNotes() {
  const navigate = useNavigate();
  const warehouse = useWarehouseFilter();
  return (
    <>
      <PageHeader title="Credit notes" />
      <ListView path="/credit-notes" filters={[warehouse, ...range]} onRow={(r) => navigate(`/sales/${r.invoiceId}`)} columns={[
        { key: 'number', label: 'Credit note' }, { key: 'date', label: 'Date', type: 'date' }, { key: 'invoice', label: 'Invoice', render: (r) => r.invoice.number }, { key: 'retailerName', label: 'Retailer' }, { key: 'reason', label: 'Reason' }, { key: 'total', label: 'Value', type: 'money' }, { key: 'toAdvance', label: 'Moved to advance', type: 'money' },
        billColumn('/credit-notes'),
      ]} />
    </>
  );
}

const STEP: Record<string, string> = { PENDING: 'Start picking', PICKING: 'Mark packed', PACKED: 'Assign', ASSIGNED: 'Dispatch' };

export function Deliveries() {
  const vehicleNumbers = useVehicleNumbers();
  const { can } = useSession();
  const warehouse = useWarehouseFilter();
  const { confirm } = useUi();
  const { run, busy } = useAction();
  const [refresh, setRefresh] = useState(0);
  const [assigning, setAssigning] = useState<any>(null);
  const [delivering, setDelivering] = useState<any>(null);
  const assignees = useApi<{ id: number; name: string }[]>(can('delivery.manage') ? '/deliveries/assignees' : null);
  const done = () => setRefresh((n) => n + 1);
  const advance = (id: number, body: object) => post(`/deliveries/${id}/advance`, body).then(done);
  const manager = can('delivery.manage');
  return (
    <>
      <PageHeader title="Deliveries">{can('reports.view') && <Link className="btn" to="/reports?report=delivery-pending">Pending delivery report</Link>}</PageHeader>
      <ListView path="/deliveries" refresh={refresh} initial={{ status: 'pending' }} filters={[
        ...(manager ? [warehouse] : []),
        { name: 'status', label: 'Status', type: 'select', options: [['pending', 'All pending'], ['PENDING', 'To pick'], ['PICKING', 'Picking'], ['PACKED', 'Packed'], ['ASSIGNED', 'Assigned'], ['DISPATCHED', 'Dispatched'], ['DELIVERED', 'Delivered'], ['PARTIALLY_DELIVERED', 'Partially delivered'], ['CANCELLED', 'Cancelled']] },
      ]} columns={[
        { key: 'number', label: 'Challan', render: (r) => <>{r.number}<div className="text-xs text-slate-400">{r.invoiceNumber}</div></> }, { key: 'date', label: 'Date', type: 'date' },
        { key: 'retailerName', label: 'Deliver to', render: (r) => <>{r.retailerName}<div className="text-xs text-slate-400">{r.address} · {r.phone}</div></> },
        { key: 'items', label: 'Items (pick list)', render: (r) => r.lines.map((l: any) => <div key={l.id} className="text-xs">{qty(l.qty)} {l.unit} {l.description}{['DELIVERED', 'PARTIALLY_DELIVERED'].includes(r.status) && ` (delivered ${qty(l.deliveredQty)})`}</div>) },
        { key: 'assigneeName', label: 'Delivery person', render: (r) => <>{r.assigneeName}<div className="text-xs text-slate-400">{r.vehicleNo} {r.driverName}</div></> },
        { key: 'status', label: 'Status', render: (r) => <Badge value={r.status} /> },
        billColumn('/deliveries'),
        { key: 'act', label: '', render: (r) => (
          <div className="flex justify-end gap-1">
            {STEP[r.status] && (manager || r.status === 'ASSIGNED') && <button className="btn btn-sm btn-primary" disabled={busy} onClick={() => (r.status === 'PACKED' ? setAssigning(r) : run(() => advance(r.id, { action: 'next' }), 'Challan updated'))}>{STEP[r.status]}</button>}
            {r.status === 'DISPATCHED' && <button className="btn btn-sm btn-primary" onClick={() => setDelivering(r)}>Confirm delivery</button>}
            {manager && ['PENDING', 'PICKING', 'PACKED', 'ASSIGNED'].includes(r.status) && <button className="btn btn-sm" disabled={busy} onClick={async () => { if (await confirm('Cancel challan', `Cancel ${r.number}?`, true)) run(() => advance(r.id, { action: 'cancel' }), 'Challan cancelled'); }}>Cancel</button>}
          </div>
        ) },
      ]} />
      {assigning && <FormModal title={`Assign ${assigning.number}`} submitLabel="Assign" success="Assigned" onClose={() => setAssigning(null)}
        fields={[{ name: 'assigneeId', label: 'Delivery person', type: 'select', required: true, options: (assignees.data ?? []).map((a) => [a.id, a.name]), hint: 'Users with the Delivery Executive role' }, { name: 'vehicleNo', label: 'Vehicle number', required: true, list: vehicleNumbers, hint: 'Pick your own vehicle or type a hired one' }, { name: 'driverName', label: 'Driver name', hint: "Left blank, the vehicle's usual driver is used" }]}
        onSubmit={(v) => advance(assigning.id, { action: 'next', assigneeId: Number(v.assigneeId), vehicleNo: v.vehicleNo, driverName: v.driverName || undefined })} />}
      {delivering && <FormModal title={`Confirm delivery of ${delivering.number}`} submitLabel="Confirm" success="Delivery recorded" onClose={() => setDelivering(null)}
        initial={Object.fromEntries(delivering.lines.map((l: any) => [`q${l.id}`, Number(l.qty)]))}
        fields={delivering.lines.map((l: any) => ({ name: `q${l.id}`, label: `${l.description} (${l.unit}, sent ${qty(l.qty)})`, type: 'number' as const, required: true, wide: true }))}
        onSubmit={(v) => advance(delivering.id, { action: 'deliver', delivered: delivering.lines.map((l: any) => ({ lineId: l.id, qty: Number(v[`q${l.id}`]) })) })} />}
    </>
  );
}
