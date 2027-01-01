import { Plus, SlidersHorizontal } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { date, qty, todayIso, useApi, useSession, useVehicleNumbers, useWarehouses } from '../lib';
import { LineEditor, linePayload, ProductSearch, type Line, type Lookup } from '../products';
import { Badge, ErrorBox, FormModal, ListView, PageHeader, post, Spinner, Table, useAction, useUi, type FilterDef, billColumn, BillButtons } from '../ui';

const TYPES: [string, string][] = [['OPENING', 'Opening stock'], ['IN', 'Add (found in count)'], ['OUT', 'Remove (short in count)'], ['DAMAGE', 'Mark as damaged'], ['WRITE_OFF', 'Write off damaged or expired']];

export function Inventory() {
  const { can } = useSession();
  const { mine } = useWarehouses();
  const [tab, setTab] = useState<'stock' | 'batches' | 'movements'>('stock');
  const [adjusting, setAdjusting] = useState<any>(null);
  const [product, setProduct] = useState<Lookup | null>(null);
  const [refresh, setRefresh] = useState(0);
  const warehouse: FilterDef = { name: 'warehouseId', label: 'Warehouse', type: 'select', options: mine.map((w) => [w.id, w.name]) };
  const adding = (t: string) => t === 'OPENING' || t === 'IN';
  const open = (initial: any = {}, p: Lookup | null = null) => { setProduct(p); setAdjusting({ date: todayIso(), type: '', unit: p?.baseUnit ?? '', ...initial }); };
  return (
    <>
      <PageHeader title="Inventory">{can('inventory.adjust') && <button className="btn btn-primary" onClick={() => open()}><SlidersHorizontal size={15} />Adjust stock</button>}</PageHeader>
      <div className="mb-3 flex gap-1" role="tablist">
        {([['stock', 'Stock by product'], ['batches', 'Batches and expiry'], ['movements', 'Movement history']] as const).map(([k, t]) => <button key={k} role="tab" aria-selected={tab === k} className={`btn ${tab === k ? 'btn-primary' : ''}`} onClick={() => setTab(k)}>{t}</button>)}
      </div>
      {tab === 'stock' && <ListView key="stock" path="/inventory/stock" refresh={refresh} filters={[warehouse, { name: 'status', label: 'Level', type: 'select', options: [['low', 'Low stock only']] }]} columns={[
        { key: 'sku', label: 'SKU' }, { key: 'name', label: 'Product' }, { key: 'category', label: 'Category' }, { key: 'qty', label: 'Saleable', type: 'qty' }, { key: 'damaged', label: 'Damaged', type: 'qty' }, { key: 'unit', label: 'Unit' }, { key: 'minStock', label: 'Minimum', type: 'qty' }, { key: 'value', label: 'Value (FIFO)', type: 'money' },
        { key: 'low', label: '', render: (r) => r.low && <Badge value="Low stock" tone="bg-red-100 text-red-800" /> },
      ]} />}
      {tab === 'batches' && <ListView key="batches" path="/inventory/batches" refresh={refresh} filters={[warehouse, { name: 'status', label: 'Show', type: 'select', options: [['saleable', 'Saleable'], ['damaged', 'Damaged'], ['expiring', 'Expiring or expired']] }]} columns={[
        { key: 'productName', label: 'Product' }, { key: 'warehouseName', label: 'Warehouse' }, { key: 'batchNo', label: 'Batch' }, { key: 'expiryDate', label: 'Expiry', type: 'date' }, { key: 'qty', label: 'Quantity', type: 'qty' }, { key: 'unit', label: 'Unit' }, { key: 'unitCost', label: 'Unit cost', type: 'money' }, { key: 'value', label: 'Value', type: 'money' },
        { key: 'state', label: '', render: (r) => r.damaged ? <Badge value="Damaged" tone="bg-red-100 text-red-800" /> : r.expired ? <Badge value="Expired" tone="bg-red-100 text-red-800" /> : null },
        ...(can('inventory.adjust') ? [{ key: 'act', label: '', render: (r: any) => <button className="btn btn-sm" onClick={() => open({ type: r.damaged || r.expired ? 'WRITE_OFF' : 'DAMAGE', warehouseId: r.warehouseId, batchId: r.id, batchNo: r.batchNo }, { ...r.product, units: [] })}>{r.damaged || r.expired ? 'Write off' : 'Mark damaged'}</button> }] : []),
      ]} />}
      {tab === 'movements' && <ListView key="movements" path="/inventory/movements" refresh={refresh} filters={[warehouse, { name: 'from', label: 'From', type: 'date' }, { name: 'to', label: 'To', type: 'date' }]} columns={[
        { key: 'createdAt', label: 'Recorded', type: 'datetime' }, { key: 'type', label: 'Type', render: (r) => <Badge value={r.type} /> }, { key: 'refNo', label: 'Reference' }, { key: 'productName', label: 'Product' }, { key: 'warehouseName', label: 'Warehouse' }, { key: 'batchNo', label: 'Batch' }, { key: 'qty', label: 'Quantity', type: 'qty' }, { key: 'unit', label: 'Unit' }, { key: 'userName', label: 'By' },
      ]} />}
      {adjusting && (
        <FormModal title="Stock adjustment" initial={adjusting} submitLabel="Post adjustment" success="Stock adjusted" onClose={() => setAdjusting(null)}
          fields={[
            { name: 'type', label: 'What happened', type: 'select', options: TYPES, required: true }, { name: 'warehouseId', label: 'Warehouse', type: 'select', options: mine.map((w) => [w.id, w.name]), required: true },
            { name: 'unit', label: 'Unit', type: 'select', required: true, options: product ? [product.baseUnit, ...product.units.map((u) => u.unit)].map((u) => [u, u]) : [] }, { name: 'qty', label: 'Quantity', type: 'number', required: true },
            { name: 'date', label: 'Date', type: 'date' }, { name: 'reason', label: 'Reason', required: true },
          ]}
          onSubmit={async (v) => {
            if (!product) throw new Error('Select a product.');
            await post('/inventory/adjustments', { type: v.type, warehouseId: Number(v.warehouseId), productId: product.id, unit: v.unit, qty: Number(v.qty), date: v.date || undefined, reason: v.reason, batchId: adding(v.type) ? undefined : v.batchId, batchNo: adding(v.type) ? v.batchNo || undefined : undefined, expiryDate: v.expiryDate || undefined, unitCost: adding(v.type) ? Number(v.unitCost) : undefined });
            setRefresh((n) => n + 1);
          }}>
          {(v, set) => (
            <div className="mt-3">
              <span className="label">Product *</span>
              {product ? <div className="input flex justify-between"><span>{product.name}{v.batchId && ` · batch ${v.batchNo}`}</span>{!v.batchId && <button type="button" className="text-indigo-600" onClick={() => setProduct(null)}>Change</button>}</div>
                : <ProductSearch onPick={(p) => { setProduct(p); set('unit', p.baseUnit); }} />}
              {adding(v.type) && (
                <div className="mt-3 grid gap-3 sm:grid-cols-3">
                  <label><span className="label">Cost per {v.unit || 'unit'} (excl. GST) *</span><input className="input" type="number" step="any" min="0" required value={v.unitCost ?? ''} onChange={(e) => set('unitCost', e.target.value)} /></label>
                  <label><span className="label">Batch number</span><input className="input" value={v.batchNo ?? ''} onChange={(e) => set('batchNo', e.target.value)} /></label>
                  <label><span className="label">Expiry date</span><input className="input" type="date" value={v.expiryDate ?? ''} onChange={(e) => set('expiryDate', e.target.value)} /></label>
                </div>
              )}
            </div>
          )}
        </FormModal>
      )}
    </>
  );
}

export function Transfers() {
  const navigate = useNavigate();
  const { can } = useSession();
  const { mine } = useWarehouses();
  return (
    <>
      <PageHeader title="Stock transfers">{can('transfer.create') && <Link className="btn btn-primary" to="/transfers/new"><Plus size={15} />New transfer</Link>}</PageHeader>
      <ListView path="/transfers" onRow={(r) => navigate(`/transfers/${r.id}`)} filters={[
        { name: 'warehouseId', label: 'Warehouse', type: 'select', options: mine.map((w) => [w.id, w.name]) },
        { name: 'status', label: 'Status', type: 'select', options: ['REQUESTED', 'APPROVED', 'IN_TRANSIT', 'RECEIVED', 'REJECTED', 'CANCELLED'].map((s) => [s, s.replaceAll('_', ' ')]) },
      ]} columns={[{ key: 'number', label: 'Transfer' }, { key: 'date', label: 'Date', type: 'date' }, { key: 'fromName', label: 'From' }, { key: 'toName', label: 'To' }, { key: 'requestedByName', label: 'Requested by' }, { key: 'status', label: 'Status', render: (r) => <Badge value={r.status} /> }, billColumn('/transfers')]} />
    </>
  );
}

export function NewTransfer() {
  const navigate = useNavigate();
  const { all } = useWarehouses();
  const active = all.filter((w) => w.active);
  const [form, setForm] = useState({ fromId: '', toId: '', notes: '' });
  const [lines, setLines] = useState<Line[]>([]);
  const { busy, run } = useAction();
  const select = (k: 'fromId' | 'toId', title: string) => (
    <label><span className="label">{title} *</span><select className="input" required value={form[k]} onChange={(e) => { setForm({ ...form, [k]: e.target.value }); if (k === 'fromId') setLines([]); }}><option value="">Select…</option>{active.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select></label>
  );
  const from = active.find((w) => String(w.id) === form.fromId);
  return (
    <form onSubmit={(e) => { e.preventDefault(); run(async () => { const t = await post('/transfers', { fromId: Number(form.fromId), toId: Number(form.toId), notes: form.notes || undefined, lines: linePayload(lines) }); navigate(`/transfers/${t.id}`); }, 'Transfer requested'); }}>
      <PageHeader title="New stock transfer" />
      <div className="card mb-4 grid gap-3 p-4 sm:grid-cols-3">
        {select('fromId', 'From warehouse')}{select('toId', 'To warehouse')}
        <label><span className="label">Notes</span><input className="input" value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></label>
      </div>
      <div className="card p-4">
        <LineEditor mode="transfer" warehouseId={from?.accessible ? form.fromId : undefined} showStock={!!from?.accessible} lines={lines} onChange={setLines} />
        <div className="mt-4 flex justify-end"><button className="btn btn-primary" disabled={busy || !lines.length || !form.fromId || form.fromId === form.toId}>Request transfer</button></div>
      </div>
    </form>
  );
}

export function TransferDetail() {
  const vehicleNumbers = useVehicleNumbers();
  const { id } = useParams();
  const { can, user } = useSession();
  const { confirm } = useUi();
  const { run, busy } = useAction();
  const { data: t, error, reload } = useApi(`/transfers/${id}`);
  const [dispatching, setDispatching] = useState(false);
  const [receiving, setReceiving] = useState(false);
  if (error) return <ErrorBox message={error} />;
  if (!t) return <Spinner />;
  const at = (w: number) => user.allWarehouses || user.warehouseIds.includes(w);
  const act = async (action: string, title: string) => { if (await confirm(title, `${title} ${t.number}?`, action !== 'approve')) await run(async () => { await post(`/transfers/${id}/${action}`); reload(); }, 'Transfer updated'); };
  return (
    <>
      <PageHeader title={`Transfer ${t.number}`}>
        <BillButtons path={`/transfers/${id}`} />
        {t.status === 'REQUESTED' && can('transfer.approve') && at(t.fromId) && <><button className="btn btn-primary" disabled={busy} onClick={() => act('approve', 'Approve transfer')}>Approve</button><button className="btn btn-danger" disabled={busy} onClick={() => act('reject', 'Reject transfer')}>Reject</button></>}
        {t.status === 'APPROVED' && can('transfer.approve') && at(t.fromId) && <button className="btn btn-primary" onClick={() => setDispatching(true)}>Dispatch</button>}
        {t.status === 'IN_TRANSIT' && can('transfer.receive') && at(t.toId) && <button className="btn btn-primary" onClick={() => setReceiving(true)}>Confirm receipt</button>}
        {['REQUESTED', 'APPROVED'].includes(t.status) && can('transfer.create') && <button className="btn" disabled={busy} onClick={() => act('cancel', 'Cancel transfer')}>Cancel</button>}
      </PageHeader>
      <div className="card mb-4 grid gap-3 p-4 sm:grid-cols-4">
        {([['From', t.fromName], ['To', t.toName], ['Date', date(t.date)], ['Status', <Badge value={t.status} />], ['Requested by', t.requestedByName], ['Approved by', t.approvedByName ?? '-'], ['Vehicle', t.vehicleNo ?? '-'], ['Received by', t.receivedByName ?? '-']] as [string, React.ReactNode][])
          .map(([k, v]) => <div key={k}><div className="text-xs text-slate-500">{k}</div><div className="font-medium">{v}</div></div>)}
      </div>
      <div className="card"><Table rows={t.lines} columns={[{ key: 'productName', label: 'Product' }, { key: 'unit', label: 'Unit' }, { key: 'qty', label: 'Quantity', type: 'qty' }, { key: 'receivedQty', label: 'Received', type: 'qty' }]} /></div>
      {dispatching && <FormModal title="Dispatch stock" size="sm" submitLabel="Dispatch" success="Stock is now in transit" onClose={() => setDispatching(false)} fields={[{ name: 'vehicleNo', label: 'Vehicle number', wide: true, list: vehicleNumbers }]} onSubmit={async (v) => { await post(`/transfers/${id}/dispatch`, { vehicleNo: v.vehicleNo || undefined }); reload(); }} />}
      {receiving && (
        <FormModal title="Confirm receipt" submitLabel="Receive stock" success="Stock received" onClose={() => setReceiving(false)} initial={Object.fromEntries(t.lines.map((l: any) => [`q${l.id}`, Number(l.qty)]))}
          fields={t.lines.map((l: any) => ({ name: `q${l.id}`, label: `${l.productName} (${l.unit}, sent ${qty(l.qty)})`, type: 'number' as const, required: true, wide: true }))}
          onSubmit={async (v) => { await post(`/transfers/${id}/receive`, { lines: t.lines.map((l: any) => ({ lineId: l.id, qty: Number(v[`q${l.id}`]) })) }); reload(); }}>
          {() => <p className="mt-3 text-xs text-slate-500">Any shortage against the dispatched quantity is booked as a stock loss. Dispatched value is held as stock in transit until received.</p>}
        </FormModal>
      )}
    </>
  );
}
