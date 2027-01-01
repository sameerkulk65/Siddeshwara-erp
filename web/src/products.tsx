import { ScanLine, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api, money, qs, qty } from './lib';

export interface Lookup {
  id: number; name: string; sku: string; barcode?: string; baseUnit: string; gstRate: string; price: string; purchasePrice: string;
  available: string; exact: boolean; units: { unit: string; factor: string }[];
}
export interface Line { key: number; product: Lookup; unit: string; qty: string; rate: string; discountPct: string }

export const factorOf = (p: Lookup, unit: string) => (unit === p.baseUnit ? 1 : Number(p.units.find((u) => u.unit === unit)?.factor ?? 1));

/** Search by name, SKU or barcode. A scanner's Enter on an exact match adds the product directly. */
export function ProductSearch({ warehouseId, retailerId, onPick, autoFocus }: { warehouseId?: number | string; retailerId?: number | string; onPick: (p: Lookup) => void; autoFocus?: boolean }) {
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<Lookup[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const latest = useRef('');
  const find = async (term: string) => api<Lookup[]>('/products/lookup' + qs({ q: term, warehouseId, retailerId }));
  useEffect(() => {
    latest.current = q;
    if (!open) return;
    const t = setTimeout(() => find(q).then((r) => { if (latest.current === q) { setRows(r); setActive(0); } }).catch(() => setRows([])), 200);
    return () => clearTimeout(t);
  }, [q, open, warehouseId, retailerId]);
  const pick = (p: Lookup) => { onPick(p); setQ(''); setRows([]); setOpen(false); };
  return (
    <div className="relative">
      <ScanLine size={15} className="absolute top-2.5 left-2.5 text-slate-400" />
      <input className="input pl-8" autoFocus={autoFocus} placeholder="Scan barcode or search product by name or SKU" aria-label="Add product" value={q}
        onChange={(e) => { setQ(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={async (e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(a + 1, rows.length - 1)); }
          if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
          if (e.key === 'Enter') {
            e.preventDefault();
            const typed = e.currentTarget.value;
            const result = typed ? await find(typed).catch(() => []) : rows;
            const hit = result.find((r) => r.exact) ?? result[active] ?? result[0];
            if (hit) pick(hit);
          }
        }} />
      {open && rows.length > 0 && (
        <ul className="card absolute z-20 mt-1 max-h-72 w-full overflow-auto" role="listbox">
          {rows.map((p, i) => (
            <li key={p.id} role="option" aria-selected={i === active}>
              <button type="button" className={`flex w-full justify-between gap-4 px-3 py-2 text-left hover:bg-indigo-50 ${i === active ? 'bg-indigo-50' : ''}`} onMouseDown={(e) => { e.preventDefault(); pick(p); }}>
                <span>{p.name} <span className="text-xs text-slate-400">{p.sku}</span></span>
                <span className="text-xs whitespace-nowrap text-slate-500">{warehouseId ? `${qty(p.available)} ${p.baseUnit} · ` : ''}{money(p.price)}/{p.baseUnit}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Editable document lines, shared by purchase orders, sales and transfers. */
export function LineEditor({ lines, onChange, warehouseId, retailerId, mode, showStock, amounts }: {
  lines: Line[]; onChange: (l: Line[]) => void; warehouseId?: string | number; retailerId?: string | number;
  mode: 'sale' | 'purchase' | 'transfer'; showStock?: boolean; amounts?: any[];
}) {
  const rateFor = (p: Lookup, unit: string) => String(Number((Number(mode === 'purchase' ? p.purchasePrice : p.price) * factorOf(p, unit)).toFixed(4)));
  const add = (p: Lookup) => {
    const unit = p.units[0]?.unit ?? p.baseUnit;
    // A sale rate left blank is priced by the server, so retailer prices and tax mode always apply.
    onChange([...lines, { key: Date.now() + Math.random(), product: p, unit, qty: '1', rate: mode === 'purchase' ? rateFor(p, unit) : '', discountPct: '' }]);
  };
  const set = (key: number, patch: Partial<Line>) => onChange(lines.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  return (
    <div>
      <ProductSearch warehouseId={warehouseId} retailerId={retailerId} onPick={add} />
      {lines.length > 0 && (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full">
            <thead><tr className="border-b text-left text-xs text-slate-500 uppercase">
              <th className="py-1">Product</th><th className="w-28">Unit</th><th className="w-24">Qty</th>
              {mode !== 'transfer' && <th className="w-32">Rate / unit</th>}
              {mode === 'sale' && <th className="w-20">Disc %</th>}
              {mode !== 'transfer' && <th className="w-16 text-right">GST</th>}
              {amounts && <th className="w-32 text-right">Amount</th>}
              <th className="w-10" />
            </tr></thead>
            <tbody>
              {lines.map((l, i) => {
                const short = showStock && Number(l.qty) * factorOf(l.product, l.unit) > Number(l.product.available);
                return (
                  <tr key={l.key} className="border-b border-slate-100 align-top">
                    <td className="py-2 pr-2">{l.product.name}
                      {showStock && <div className={`text-xs ${short ? 'text-red-600' : 'text-slate-400'}`}>{short ? 'Not enough stock: ' : 'In stock: '}{qty(l.product.available)} {l.product.baseUnit}</div>}
                    </td>
                    <td className="py-1.5 pr-2"><select className="input" aria-label="Unit" value={l.unit} onChange={(e) => set(l.key, { unit: e.target.value, rate: mode === 'purchase' ? rateFor(l.product, e.target.value) : '' })}>
                      <option value={l.product.baseUnit}>{l.product.baseUnit}</option>
                      {l.product.units.map((u) => <option key={u.unit} value={u.unit}>{u.unit} = {qty(u.factor)} {l.product.baseUnit}</option>)}
                    </select></td>
                    <td className="py-1.5 pr-2"><input className="input" type="number" min="0.001" step="any" required aria-label="Quantity" value={l.qty} onChange={(e) => set(l.key, { qty: e.target.value })} /></td>
                    {mode !== 'transfer' && <td className="py-1.5 pr-2"><input className="input" type="number" min="0" step="any" aria-label="Rate" required={mode === 'purchase'} placeholder={amounts?.[i] ? String(Number(amounts[i].rate)) : 'auto'} value={l.rate} onChange={(e) => set(l.key, { rate: e.target.value })} /></td>}
                    {mode === 'sale' && <td className="py-1.5 pr-2"><input className="input" type="number" min="0" max="100" step="any" aria-label="Discount percent" value={l.discountPct} onChange={(e) => set(l.key, { discountPct: e.target.value })} /></td>}
                    {mode !== 'transfer' && <td className="py-2 text-right">{Number(l.product.gstRate)}%</td>}
                    {amounts && <td className="py-2 text-right tabular-nums">{amounts[i] ? money(amounts[i].total) : '…'}</td>}
                    <td className="py-2 text-right"><button type="button" className="text-slate-400 hover:text-red-600" aria-label={`Remove ${l.product.name}`} onClick={() => onChange(lines.filter((x) => x.key !== l.key))}><Trash2 size={15} /></button></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {!lines.length && <p className="py-6 text-center text-slate-400">Add products to continue.</p>}
    </div>
  );
}

export const linePayload = (lines: Line[]) => lines.map((l) => ({
  productId: l.product.id, unit: l.unit, qty: Number(l.qty),
  ...(l.rate !== '' ? { rate: Number(l.rate) } : {}), ...(l.discountPct !== '' ? { discountPct: Number(l.discountPct) } : {}),
}));
