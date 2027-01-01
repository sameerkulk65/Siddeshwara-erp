import { Pencil, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, date, money, qty, STATES, useApi, useSession, useWarehouses } from '../lib';
import { ProductSearch } from '../products';
import { Badge, clean, ErrorBox, FormModal, ListView, PageHeader, Spinner, Table, useAction, useUi, type Column, type FieldDef, type FilterDef } from '../ui';

const STATUS: FilterDef = { name: 'status', label: 'Status', type: 'select', options: [['active', 'Active'], ['inactive', 'Inactive']] };
const activeCol: Column = { key: 'active', label: 'Status', render: (r) => <Badge value={r.active ? 'Active' : 'Inactive'} tone={r.active ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-200 text-slate-600'} /> };
const stateField: FieldDef = { name: 'stateCode', label: 'State', type: 'select', options: STATES.map(([c, n]) => [c, `${n} (${c})`]), required: true };

/** List, add and edit screen shared by the simple masters. */
function Master({ title, noun, path, columns, fields, defaults = {}, permission, onRow }: {
  title: string; noun: string; path: string; columns: Column[]; fields: FieldDef[]; defaults?: Record<string, any>; permission: string; onRow?: (r: any) => void;
}) {
  const { can } = useSession();
  const [editing, setEditing] = useState<any>(null);
  const [refresh, setRefresh] = useState(0);
  const all: Column[] = can(permission)
    ? [...columns, { key: 'edit', label: '', render: (r) => <button className="btn btn-sm" aria-label={`Edit ${noun}`} onClick={(e) => { e.stopPropagation(); setEditing(r); }}><Pencil size={13} />Edit</button> }]
    : columns;
  return (
    <>
      <PageHeader title={title}>{can(permission) && <button className="btn btn-primary" onClick={() => setEditing(defaults)}><Plus size={15} />Add {noun}</button>}</PageHeader>
      <ListView path={path} columns={all} filters={[STATUS]} refresh={refresh} onRow={onRow} />
      {editing && (
        <FormModal title={editing.id ? `Edit ${noun}` : `Add ${noun}`} fields={fields} initial={editing} onClose={() => setEditing(null)}
          onSubmit={async (v) => { await api(editing.id ? `${path}/${editing.id}` : path, { method: editing.id ? 'PUT' : 'POST', body: clean(v, fields) }); setRefresh((n) => n + 1); }} />
      )}
    </>
  );
}

const contactFields: FieldDef[] = [
  { name: 'gstin', label: 'GSTIN' }, stateField, { name: 'phone', label: 'Phone', required: true }, { name: 'email', label: 'Email', type: 'email' },
  { name: 'address', label: 'Address (include PIN code)', type: 'textarea', required: true, wide: true }, { name: 'city', label: 'City' },
];

export const Suppliers = () => (
  <Master title="Suppliers" noun="supplier" path="/suppliers" permission="supplier.manage" defaults={{ active: true, stateCode: '29', paymentTermDays: 30 }}
    columns={[{ key: 'name', label: 'Supplier' }, { key: 'gstin', label: 'GSTIN' }, { key: 'phone', label: 'Phone' }, { key: 'city', label: 'City' }, { key: 'paymentTermDays', label: 'Terms (days)', type: 'qty' }, { key: 'outstanding', label: 'We owe', type: 'money' }, activeCol]}
    fields={[{ name: 'name', label: 'Supplier name', required: true }, { name: 'contactPerson', label: 'Contact person' }, ...contactFields, { name: 'paymentTermDays', label: 'Payment terms (days)', type: 'number' }, { name: 'active', label: 'Active', type: 'checkbox' }]} />
);

export function Retailers() {
  const navigate = useNavigate();
  return (
    <Master title="Retailers" noun="retailer" path="/retailers" permission="retailer.manage" defaults={{ active: true, stateCode: '29', creditLimit: 0, creditDays: 0 }} onRow={(r) => navigate(`/retailers/${r.id}`)}
      columns={[{ key: 'shopName', label: 'Shop' }, { key: 'ownerName', label: 'Owner' }, { key: 'phone', label: 'Phone' }, { key: 'city', label: 'City' }, { key: 'creditLimit', label: 'Credit limit', type: 'money' }, { key: 'creditDays', label: 'Days', type: 'qty' }, { key: 'outstanding', label: 'Outstanding', type: 'money' }, activeCol]}
      fields={[{ name: 'shopName', label: 'Shop name', required: true }, { name: 'ownerName', label: 'Owner name', required: true }, ...contactFields, { name: 'creditLimit', label: 'Credit limit (₹)', type: 'number' }, { name: 'creditDays', label: 'Credit period (days)', type: 'number' }, { name: 'active', label: 'Active', type: 'checkbox' }]} />
  );
}

export function RetailerDetail() {
  const { id } = useParams();
  const { can } = useSession();
  const { confirm } = useUi();
  const { busy, run } = useAction();
  const { data: r, error, reload } = useApi(`/retailers/${id}`);
  const [product, setProduct] = useState<any>(null);
  const [price, setPrice] = useState('');
  if (error) return <ErrorBox message={error} />;
  if (!r) return <Spinner />;
  return (
    <>
      <PageHeader title={r.shopName}>
        {can('reports.view') && <Link className="btn" to={`/reports?report=retailer-ledger&retailerId=${r.id}`}>Ledger</Link>}
        {can('sales.view') && <Link className="btn" to={`/sales?retailerId=${r.id}`}>Invoices</Link>}
        {can('payment.receive') && <Link className="btn btn-primary" to={`/payments?retailerId=${r.id}`}>Receive payment</Link>}
      </PageHeader>
      <div className="card mb-4 grid gap-3 p-4 sm:grid-cols-4">
        {[['Owner', r.ownerName], ['Phone', r.phone], ['GSTIN', r.gstin ?? 'Unregistered'], ['Address', r.address], ['Credit limit', money(r.creditLimit)], ['Credit period', `${r.creditDays} days`], ...(r.outstanding === undefined ? [] : [['Outstanding', money(r.outstanding)], ['Available credit', money(Number(r.creditLimit) - Number(r.outstanding))]])]
          .map(([k, v]) => <div key={k}><div className="text-xs text-slate-500">{k}</div><div className="font-medium">{v}</div></div>)}
      </div>
      <div className="card">
        <div className="border-b p-3"><h2 className="font-semibold">Special prices for this retailer</h2><p className="text-xs text-slate-500">Price per base unit, excluding GST.</p></div>
        {can('retailer.manage') && (
          <form className="flex flex-wrap items-end gap-2 border-b p-3" onSubmit={(e) => { e.preventDefault(); run(async () => { await api(`/retailers/${id}/prices/${product.id}`, { method: 'PUT', body: { price: Number(price) } }); setProduct(null); setPrice(''); reload(); }, 'Price saved'); }}>
            <div className="w-80">{product ? <div className="input flex justify-between"><span>{product.name} ({money(product.sellingPrice ?? product.price)}/{product.baseUnit})</span><button type="button" onClick={() => setProduct(null)}>Change</button></div> : <ProductSearch onPick={setProduct} />}</div>
            <input className="input w-36" type="number" step="any" min="0.01" required placeholder="Special price" aria-label="Special price" value={price} onChange={(e) => setPrice(e.target.value)} />
            <button className="btn btn-primary" disabled={!product || busy}>Set price</button>
          </form>
        )}
        <Table rows={r.prices} empty="This retailer pays the standard selling price." columns={[
          { key: 'name', label: 'Product', render: (p) => p.product.name },
          { key: 'standard', label: 'Standard', render: (p) => money(p.product.sellingPrice) },
          { key: 'price', label: 'Special', render: (p) => `${money(p.price)} / ${p.product.baseUnit}` },
          { key: 'x', label: '', render: (p) => can('retailer.manage') && <button className="btn btn-sm" aria-label="Remove price" onClick={async () => { if (await confirm('Remove price', `Remove the special price for ${p.product.name}?`, true)) run(async () => { await api(`/retailers/${id}/prices/${p.productId}`, { method: 'DELETE' }); reload(); }, 'Price removed'); }}><Trash2 size={13} /></button> },
        ]} />
      </div>
    </>
  );
}

export const Warehouses = () => (
  <Master title="Warehouses" noun="warehouse" path="/warehouses" permission="warehouse.manage" defaults={{ active: true, stateCode: '29' }}
    columns={[{ key: 'code', label: 'Code' }, { key: 'name', label: 'Warehouse' }, { key: 'city', label: 'City' }, { key: 'managerName', label: 'Manager' }, { key: 'contactPhone', label: 'Contact' }, activeCol]}
    fields={[{ name: 'code', label: 'Warehouse code', required: true }, { name: 'name', label: 'Name', required: true }, { name: 'address', label: 'Address (include PIN code)', type: 'textarea', required: true, wide: true }, { name: 'city', label: 'City' }, stateField, { name: 'managerName', label: 'Manager' }, { name: 'contactPhone', label: 'Contact phone' }, { name: 'active', label: 'Active', type: 'checkbox' }]} />
);

const VEHICLE_TYPES: [string, string][] = [['LORRY', 'Lorry'], ['MINI_TRUCK', 'Mini truck'], ['TEMPO', 'Tempo'], ['PICKUP', 'Pickup'], ['THREE_WHEELER', 'Three wheeler (goods auto)'], ['TWO_WHEELER', 'Two wheeler']];

export function Vehicles() {
  const { mine } = useWarehouses();
  const expiry = (key: string, label: string): Column => ({ key, label, render: (r) => (r[key] ? date(r[key]) : '-') });
  return (
    <Master title="Vehicles" noun="vehicle" path="/vehicles" permission="delivery.manage" defaults={{ active: true, type: 'LORRY' }}
      columns={[
        { key: 'number', label: 'Number' }, { key: 'type', label: 'Type', render: (r) => VEHICLE_TYPES.find(([v]) => v === r.type)?.[1] },
        { key: 'make', label: 'Make' }, { key: 'capacityKg', label: 'Capacity (kg)', type: 'qty' }, { key: 'warehouseName', label: 'Warehouse' },
        { key: 'driverName', label: 'Driver', render: (r) => <>{r.driverName}<div className="text-xs text-slate-400">{r.driverPhone}</div></> },
        expiry('insuranceExpiry', 'Insurance till'), expiry('fitnessExpiry', 'Fitness till'),
        { key: 'alerts', label: 'Documents', render: (r) => (r.alerts.length ? r.alerts.map((a: string) => <Badge key={a} value={a} tone={a.endsWith('expired') ? 'bg-red-100 text-red-800' : 'bg-amber-100 text-amber-800'} />) : '-') },
        { key: 'onTrip', label: 'Now', render: (r) => (r.onTrip ? <Badge value={`Out: ${r.onTrip}`} tone="bg-indigo-100 text-indigo-800" /> : 'At base') },
        activeCol,
      ]}
      fields={[
        { name: 'number', label: 'Registration number', required: true }, { name: 'type', label: 'Type', type: 'select', required: true, options: VEHICLE_TYPES },
        { name: 'make', label: 'Make and model' }, { name: 'capacityKg', label: 'Load capacity (kg)', type: 'number', step: '1' },
        { name: 'warehouseId', label: 'Based at', type: 'select', required: true, options: mine.map((w) => [w.id, w.name]) }, { name: 'driverName', label: 'Usual driver' },
        { name: 'driverPhone', label: 'Driver phone' }, { name: 'insuranceExpiry', label: 'Insurance valid till', type: 'date' },
        { name: 'fitnessExpiry', label: 'Fitness certificate valid till', type: 'date' }, { name: 'permitExpiry', label: 'Permit valid till', type: 'date' },
        { name: 'pucExpiry', label: 'Pollution (PUC) valid till', type: 'date' }, { name: 'active', label: 'Active', type: 'checkbox' },
      ]} />
  );
}

export function Products() {
  const { can } = useSession();
  const { data: meta, reload } = useApi<{ units: string[]; categories: string[]; brands: string[] }>('/products/meta');
  const { data: settings } = useApi('/admin/settings');
  const [editing, setEditing] = useState<any>(null);
  const [refresh, setRefresh] = useState(0);
  const units: [string, string][] = (meta?.units ?? []).map((u) => [u, u]);
  const fields: FieldDef[] = [
    { name: 'name', label: 'Product name', required: true, wide: true }, { name: 'sku', label: 'SKU', required: true }, { name: 'barcode', label: 'Barcode' },
    { name: 'category', label: 'Category', required: true, list: meta?.categories }, { name: 'brand', label: 'Brand', list: meta?.brands },
    { name: 'hsn', label: 'HSN code', required: true }, { name: 'gstRate', label: 'GST %', type: 'select', required: true, options: (settings?.gst.rates ?? []).map((r: number) => [r, `${r}%`]) },
    { name: 'baseUnit', label: 'Base unit (stock is counted in this)', type: 'select', required: true, options: units }, { name: 'minStock', label: 'Minimum stock (base units)', type: 'number' },
    { name: 'purchasePrice', label: 'Purchase price per base unit (excl. GST)', type: 'number', required: true }, { name: 'sellingPrice', label: 'Selling price per base unit (excl. GST)', type: 'number', required: true },
    { name: 'trackBatch', label: 'Require batch number', type: 'checkbox' }, { name: 'trackExpiry', label: 'Track expiry (FEFO)', type: 'checkbox' }, { name: 'active', label: 'Active', type: 'checkbox' },
  ];
  const edit = (p: any) => setEditing({ ...p, gstRate: Number(p.gstRate), purchasePrice: Number(p.purchasePrice), sellingPrice: Number(p.sellingPrice), minStock: Number(p.minStock), units: p.units.map((u: any) => ({ unit: u.unit, factor: Number(u.factor) })) });
  return (
    <>
      <PageHeader title="Products">{can('product.manage') && <button className="btn btn-primary" onClick={() => setEditing({ active: true, baseUnit: 'KG', minStock: 0, units: [] })}><Plus size={15} />Add product</button>}</PageHeader>
      <ListView path="/products" filters={[STATUS]} refresh={refresh} columns={[
        { key: 'sku', label: 'SKU' }, { key: 'name', label: 'Product' }, { key: 'category', label: 'Category' }, { key: 'brand', label: 'Brand' }, { key: 'hsn', label: 'HSN' },
        { key: 'gstRate', label: 'GST', render: (p) => `${Number(p.gstRate)}%` }, { key: 'purchasePrice', label: 'Buy', type: 'money' }, { key: 'sellingPrice', label: 'Sell', type: 'money' },
        { key: 'units', label: 'Packing', render: (p) => [p.baseUnit, ...p.units.map((u: any) => `1 ${u.unit} = ${qty(u.factor)} ${p.baseUnit}`)].join(', ') }, activeCol,
        ...(can('product.manage') ? [{ key: 'edit', label: '', render: (p: any) => <button className="btn btn-sm" onClick={() => edit(p)}><Pencil size={13} />Edit</button> }] : []),
      ]} />
      {editing && (
        <FormModal title={editing.id ? 'Edit product' : 'Add product'} fields={fields} initial={editing} onClose={() => setEditing(null)}
          onSubmit={async (v) => {
            await api(editing.id ? `/products/${editing.id}` : '/products', { method: editing.id ? 'PUT' : 'POST', body: { ...clean(v, fields), units: (v.units ?? []).filter((u: any) => u.unit && u.factor).map((u: any) => ({ unit: u.unit, factor: Number(u.factor) })) } });
            setRefresh((n) => n + 1); reload();
          }}>
          {(v, set) => (
            <div className="mt-4">
              <div className="label">Packaging and unit conversion</div>
              {(v.units ?? []).map((u: any, i: number) => {
                const update = (patch: object) => set('units', v.units.map((x: any, j: number) => (j === i ? { ...x, ...patch } : x)));
                return (
                  <div key={i} className="mb-2 flex items-center gap-2">
                    <span>1</span>
                    <select className="input w-28" aria-label="Pack unit" value={u.unit} onChange={(e) => update({ unit: e.target.value })}><option value="">Unit</option>{units.map(([x]) => <option key={x}>{x}</option>)}</select>
                    <span>=</span>
                    <input className="input w-28" type="number" step="any" min="0.0001" aria-label="Conversion factor" value={u.factor} onChange={(e) => update({ factor: e.target.value })} />
                    <span>{v.baseUnit}</span>
                    <button type="button" className="btn btn-sm" aria-label="Remove unit" onClick={() => set('units', v.units.filter((_: any, j: number) => j !== i))}><Trash2 size={13} /></button>
                  </div>
                );
              })}
              <button type="button" className="btn btn-sm" onClick={() => set('units', [...(v.units ?? []), { unit: '', factor: '' }])}><Plus size={13} />Add pack size</button>
            </div>
          )}
        </FormModal>
      )}
    </>
  );
}
