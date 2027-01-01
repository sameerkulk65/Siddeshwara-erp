import { Download, FileSpreadsheet } from 'lucide-react';
import { useSearchParams } from 'react-router-dom';
import { qs, todayIso, useApi, useWarehouses } from '../lib';
import { ErrorBox, PageHeader, Spinner, Table } from '../ui';

interface ReportInfo { key: string; title: string; group: string; filters: string[] }
const fyStart = () => { const t = todayIso(); const y = Number(t.slice(0, 4)); return `${Number(t.slice(5, 7)) >= 4 ? y : y - 1}-04-01`; };

export default function Reports() {
  const [params, setParams] = useSearchParams();
  const { data: list } = useApi<ReportInfo[]>('/reports');
  const key = params.get('report') ?? '';
  const report = list?.find((r) => r.key === key);
  const uses = (f: string) => !!report?.filters.includes(f);
  const { mine } = useWarehouses();
  const products = useApi(uses('productId') ? '/products?pageSize=500' : null);
  const retailers = useApi(uses('retailerId') ? '/retailers?pageSize=500' : null);
  const suppliers = useApi(uses('supplierId') ? '/suppliers?pageSize=500' : null);

  const value = (f: string) => params.get(f) ?? (f === 'from' ? fyStart() : f === 'to' ? todayIso() : '');
  const set = (f: string, v: string) => { const next = new URLSearchParams(params); if (v) next.set(f, v); else next.delete(f); setParams(next, { replace: true }); };
  const query = Object.fromEntries((report?.filters ?? []).map((f) => [f, value(f)]));
  const missing = (key === 'retailer-ledger' && !query.retailerId) || (key === 'supplier-ledger' && !query.supplierId);
  const { data, error, loading } = useApi(report && !missing ? `/reports/${key}${qs(query)}` : null);

  const picker = (f: string, title: string, options: [number, string][]) => uses(f) && (
    <label><span className="label">{title}</span><select className="input w-56" value={value(f)} onChange={(e) => set(f, e.target.value)}><option value="">All</option>{options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
  );
  return (
    <>
      <PageHeader title="Reports">
        {report && !missing && <><a className="btn" href={`/api/reports/${key}${qs({ ...query, format: 'xlsx' })}`}><FileSpreadsheet size={14} />Excel</a><a className="btn" href={`/api/reports/${key}${qs({ ...query, format: 'pdf' })}`}><Download size={14} />PDF</a></>}
      </PageHeader>
      <div className="card mb-4 flex flex-wrap items-end gap-3 p-3">
        <label><span className="label">Report</span>
          <select className="input w-72" value={key} onChange={(e) => setParams(e.target.value ? { report: e.target.value } : {})}>
            <option value="">Choose a report…</option>
            {[...new Set(list?.map((r) => r.group))].map((g) => <optgroup key={g} label={g}>{list!.filter((r) => r.group === g).map((r) => <option key={r.key} value={r.key}>{r.title}</option>)}</optgroup>)}
          </select>
        </label>
        {uses('from') && <label><span className="label">From</span><input type="date" className="input" value={value('from')} onChange={(e) => set('from', e.target.value)} /></label>}
        {uses('to') && <label><span className="label">{uses('from') ? 'To' : 'As on / up to'}</span><input type="date" className="input" value={value('to')} onChange={(e) => set('to', e.target.value)} /></label>}
        {picker('warehouseId', 'Warehouse', mine.map((w) => [w.id, w.name]))}
        {picker('productId', 'Product', (products.data?.rows ?? []).map((p: any) => [p.id, p.name]))}
        {picker('retailerId', 'Retailer', (retailers.data?.rows ?? []).map((p: any) => [p.id, p.shopName]))}
        {picker('supplierId', 'Supplier', (suppliers.data?.rows ?? []).map((p: any) => [p.id, p.name]))}
      </div>
      {!report ? (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {[...new Set(list?.map((r) => r.group))].map((g) => <div key={g} className="card p-3"><h2 className="mb-1 font-semibold">{g}</h2>{list!.filter((r) => r.group === g).map((r) => <button key={r.key} className="block py-1 text-left text-indigo-700 hover:underline" onClick={() => setParams({ report: r.key })}>{r.title}</button>)}</div>)}
        </div>
      ) : (
        <div className="card">
          {missing ? <p className="p-6 text-center text-slate-500">Select a {key.split('-')[0]} to view the ledger.</p>
            : error ? <ErrorBox message={error} /> : loading || !data ? <Spinner /> : <Table columns={data.columns} rows={data.rows} totals={data.totals} empty="No records for the selected filters." />}
        </div>
      )}
    </>
  );
}
