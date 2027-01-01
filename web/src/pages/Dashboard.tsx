import { lazy, Suspense, useState } from 'react';
import { Link } from 'react-router-dom';
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { BRAND, LOCATIONS, TAGLINE } from '../brand';
import { Tilt, useCountUp } from '../three/effects';
import { date, money, qs, qty, useApi, useSession, useWarehouses } from '../lib';
import { ErrorBox, PageHeader, Spinner, Table } from '../ui';

const WarehouseScene = lazy(() => import('../three/WarehouseScene'));
const SALES = '#257de0', PURCHASES = '#f47230';
const compact = (v: number) => (Math.abs(v) >= 1e7 ? `₹${(v / 1e7).toFixed(1)}Cr` : Math.abs(v) >= 1e5 ? `₹${(v / 1e5).toFixed(1)}L` : Math.abs(v) >= 1e3 ? `₹${(v / 1e3).toFixed(0)}K` : `₹${v}`);

/** Keeps each town in the same spot on the 3D map; other warehouses follow. */
const place = (name: string) => { const i = LOCATIONS.findIndex((town) => name.includes(town)); return i < 0 ? LOCATIONS.length : i; };

function Stat({ title, value, note, to, delay = 0 }: { title: string; value: any; note?: string; to: string; delay?: number }) {
  const shown = useCountUp(Number(value));
  return (
    <Tilt delay={delay}>
      <Link to={to} className="card block h-full border-t-4 border-t-indigo-500 p-4 shadow-md hover:shadow-xl">
        <div className="text-xs font-medium text-slate-500">{title}</div>
        <div className="mt-1 text-2xl font-semibold tabular-nums">{money(shown)}</div>
        {note && <div className="text-xs text-slate-400">{note}</div>}
      </Link>
    </Tilt>
  );
}
const Panel = ({ title, children, action }: { title: string; children: React.ReactNode; action?: React.ReactNode }) => (
  <section className="card min-w-0"><div className="flex items-center justify-between border-b border-slate-200 px-4 py-2.5"><h2 className="font-semibold">{title}</h2>{action}</div>{children}</section>
);

export default function Dashboard() {
  const { user } = useSession();
  const { mine } = useWarehouses();
  const [warehouseId, setWarehouse] = useState('');
  const [asTable, setAsTable] = useState(false);
  const { data: d, error } = useApi(`/dashboard${qs({ warehouseId })}`);
  const { data: vehicles } = useApi('/vehicles?status=active&pageSize=500');
  if (error) return <ErrorBox message={error} />;
  if (!d) return <Spinner />;
  const series = [d.sales && { key: 'sales', name: 'Sales', color: SALES }, d.purchases && { key: 'purchases', name: 'Purchases', color: PURCHASES }].filter(Boolean) as { key: string; name: string; color: string }[];
  // The chart rounds its axis to whole steps, so a tiny negative month (a return with no purchases) would
  // add a large empty band. Go below zero only when a negative value is big enough to see; it stays in the table.
  const values: number[] = (d.chart ?? []).flatMap((m: any) => series.map((s) => Number(m[s.key])));
  const lowest = Math.min(0, ...values);
  const floor = -lowest > Math.max(0, ...values) * 0.05 ? lowest : 0;
  return (
    <div className="space-y-4">
      <PageHeader title="Dashboard">
        <select className="input w-52" aria-label="Warehouse" value={warehouseId} onChange={(e) => setWarehouse(e.target.value)}>
          <option value="">{user.allWarehouses ? 'All warehouses' : 'My warehouses'}</option>
          {mine.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
        </select>
      </PageHeader>
      {d.warehouseStock && (
        <section className="scene-night relative overflow-hidden rounded-2xl text-white shadow-xl" aria-label="Warehouse network">
          <div className="pointer-events-none px-6 pt-5 sm:absolute sm:top-0 sm:left-0 sm:z-10 sm:max-w-64">
            <div className="text-lg font-semibold">{BRAND}</div>
            <div className="text-xs text-indigo-200">{TAGLINE}</div>
            <div className="mt-3 text-xs text-indigo-200">Carton stacks show each warehouse's share of stock value. Parked vehicles are those registered there.</div>
          </div>
          <Suspense fallback={<div className="h-[400px]" />}>
            <WarehouseScene className="h-[400px]" distance={18} shift={-0.13}
              sites={[...d.warehouseStock].sort((a: any, b: any) => place(a.name) - place(b.name)).map((w: any) => {
                const fleet: string[] = (vehicles?.rows ?? []).filter((v: any) => v.warehouseName === w.name).map((v: any) => v.type);
                return { name: w.name, note: fleet.length ? `${money(w.value)} · ${fleet.length} vehicle${fleet.length > 1 ? 's' : ''}` : money(w.value), level: w.value / Math.max(1, ...d.warehouseStock.map((x: any) => x.value)), fleet };
              })} />
          </Suspense>
        </section>
      )}

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {d.sales && <><Stat title="Sales today" value={d.sales.today} to="/sales" note="Net of returns, incl. GST" /><Stat delay={60} title="Sales this month" value={d.sales.month} to="/sales" /><Stat delay={120} title="Sales this financial year" value={d.sales.year} to="/reports" note={`From ${date(d.financialYearStart)}`} /></>}
        {d.purchases && <Stat delay={180} title="Purchases this financial year" value={d.purchases.year} to="/purchase-invoices" note={`Net of returns. This month ${money(d.purchases.month)} · today ${money(d.purchases.today)}`} />}
        {d.receivable !== undefined && <Stat delay={240} title="Retailer outstanding" value={d.receivable} to="/reminders" />}
        {d.payable !== undefined && <Stat delay={300} title="Supplier outstanding" value={d.payable} to="/purchase-invoices" />}
        {d.inventoryValue !== undefined && <Stat delay={360} title="Inventory valuation" value={d.inventoryValue} to="/inventory" note="At FIFO cost" />}
      </div>

      {d.chart && (
        <Panel title="Sales and purchases, last 12 months" action={<button className="btn btn-sm" onClick={() => setAsTable(!asTable)}>{asTable ? 'Show chart' : 'Show table'}</button>}>
          {asTable ? <Table rows={d.chart} columns={[{ key: 'month', label: 'Month' }, ...series.map((s) => ({ key: s.key, label: s.name, type: 'money' as const }))]} /> : (
            <div className="h-72 p-3">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={d.chart} barGap={2}>
                  <CartesianGrid vertical={false} stroke="#e2e8f0" />
                  <XAxis dataKey="month" tickLine={false} fontSize={12} stroke="#64748b" />
                  <YAxis domain={[floor, 'auto']} allowDataOverflow tickFormatter={compact} tickLine={false} axisLine={false} fontSize={12} stroke="#64748b" width={70} />
                  <Tooltip formatter={(v) => money(v)} cursor={{ fill: '#f1f5f9' }} />
                  {series.length > 1 && <Legend itemSorter={null} formatter={(v) => <span className="text-slate-600">{v}</span>} />}
                  {series.map((s) => <Bar key={s.key} dataKey={s.key} name={s.name} fill={s.color} radius={[4, 4, 0, 0]} maxBarSize={22} isAnimationActive={false} />)}
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </Panel>
      )}

      <div className="grid gap-4 xl:grid-cols-2">
        {d.topProducts && <Panel title="Top-selling products (this financial year)"><Table rows={d.topProducts} empty="No sales yet." columns={[{ key: 'name', label: 'Product' }, { key: 'total', label: 'Sales', type: 'money' }]} /></Panel>}
        {d.topRetailers && <Panel title="Top retailers (this financial year)"><Table rows={d.topRetailers} empty="No sales yet." columns={[{ key: 'name', label: 'Retailer' }, { key: 'total', label: 'Sales', type: 'money' }]} /></Panel>}
        {d.warehouseStock && (
          <Panel title="Stock value by warehouse">
            {d.warehouseStock.some((w: any) => w.value > 0) && (
              <div className="p-3" style={{ height: Math.max(120, d.warehouseStock.length * 44 + 30) }}>
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={d.warehouseStock} layout="vertical">
                    <CartesianGrid horizontal={false} stroke="#e2e8f0" />
                    <XAxis type="number" tickFormatter={compact} tickLine={false} fontSize={12} stroke="#64748b" />
                    <YAxis type="category" dataKey="name" width={130} tickLine={false} axisLine={false} fontSize={12} stroke="#64748b" />
                    <Tooltip formatter={(v) => money(v)} cursor={{ fill: '#f1f5f9' }} />
                    <Bar dataKey="value" name="Stock value" fill={SALES} radius={[0, 4, 4, 0]} maxBarSize={22} isAnimationActive={false} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
            <Table rows={d.warehouseStock} columns={[{ key: 'name', label: 'Warehouse' }, { key: 'products', label: 'Products', type: 'qty' }, { key: 'value', label: 'Value', type: 'money' }]} />
          </Panel>
        )}
        <Panel title="Recent transactions"><Table rows={d.recent} empty="No transactions yet." columns={[{ key: 'date', label: 'Date', type: 'date' }, { key: 'type', label: 'Type' }, { key: 'number', label: 'Number' }, { key: 'amount', label: 'Amount', type: 'money' }]} /></Panel>
        {d.lowStock && <Panel title="Low-stock products" action={<Link className="text-indigo-600" to="/inventory">View stock</Link>}><Table rows={d.lowStock} empty="Nothing is below its minimum level." columns={[{ key: 'name', label: 'Product' }, { key: 'qty', label: 'In stock', type: 'qty' }, { key: 'minStock', label: 'Minimum', type: 'qty' }, { key: 'unit', label: 'Unit' }]} /></Panel>}
        {d.expiring && <Panel title="Expiring and expired stock"><Table rows={d.expiring} empty="Nothing expiring soon." columns={[{ key: 'name', label: 'Product' }, { key: 'batchNo', label: 'Batch' }, { key: 'warehouse', label: 'Warehouse' }, { key: 'qty', label: 'Qty', render: (r) => `${qty(r.qty)} ${r.unit}` }, { key: 'expiryDate', label: 'Expiry', render: (r) => <span className={r.expired ? 'font-semibold text-red-600' : ''}>{date(r.expiryDate)}{r.expired && ' (expired)'}</span> }]} /></Panel>}
      </div>
    </div>
  );
}
