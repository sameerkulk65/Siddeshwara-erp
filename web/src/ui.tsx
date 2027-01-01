import { AlertCircle, CheckCircle2, ChevronLeft, ChevronRight, Download, Loader2, Printer, Search, X } from 'lucide-react';
import { createContext, useCallback, useContext, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { api, date, dateTime, label, money, qs, qty, useApi } from './lib';

// ---- notifications and confirmation ----
type Toast = { id: number; message: string; ok: boolean };
type Ask = { title: string; message: string; danger?: boolean; resolve: (ok: boolean) => void };
const Ui = createContext<{ toast: (m: string, ok?: boolean) => void; confirm: (title: string, message: string, danger?: boolean) => Promise<boolean> } | null>(null);
export const useUi = () => useContext(Ui)!;

export function UiProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [ask, setAsk] = useState<Ask | null>(null);
  const toast = useCallback((message: string, ok = true) => {
    const id = Math.random();
    setToasts((t) => [...t.slice(-3), { id, message, ok }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), ok ? 3500 : 7000);
  }, []);
  const confirm = useCallback((title: string, message: string, danger?: boolean) => new Promise<boolean>((resolve) => setAsk({ title, message, danger, resolve })), []);
  const answer = (v: boolean) => { ask?.resolve(v); setAsk(null); };
  return (
    <Ui.Provider value={{ toast, confirm }}>
      {children}
      {ask && (
        <Modal title={ask.title} onClose={() => answer(false)} size="sm">
          <p className="text-slate-600">{ask.message}</p>
          <div className="mt-5 flex justify-end gap-2">
            <button className="btn" onClick={() => answer(false)}>Cancel</button>
            <button className={`btn ${ask.danger ? 'btn-danger' : 'btn-primary'}`} autoFocus onClick={() => answer(true)}>Confirm</button>
          </div>
        </Modal>
      )}
      <div className="fixed right-4 bottom-4 z-[60] flex w-80 flex-col gap-2" role="status">
        {toasts.map((t) => (
          <div key={t.id} className={`flex items-start gap-2 rounded-md border bg-white p-3 shadow-lg ${t.ok ? 'border-emerald-300' : 'border-red-300'}`}>
            {t.ok ? <CheckCircle2 size={18} className="shrink-0 text-emerald-600" /> : <AlertCircle size={18} className="shrink-0 text-red-600" />}
            <span>{t.message}</span>
          </div>
        ))}
      </div>
    </Ui.Provider>
  );
}

/** Runs a mutation with a busy flag and success or error notification. */
export function useAction() {
  const { toast } = useUi();
  const [busy, setBusy] = useState(false);
  const run = useCallback(async <T,>(fn: () => Promise<T>, success?: string): Promise<T | undefined> => {
    setBusy(true);
    try { const r = await fn(); if (success) toast(success); return r; }
    catch (e: any) { toast(e.message, false); return undefined; }
    finally { setBusy(false); }
  }, [toast]);
  return { busy, run };
}

export const Spinner = () => <div className="flex justify-center p-8 text-slate-400"><Loader2 className="animate-spin" aria-label="Loading" /></div>;
export const ErrorBox = ({ message }: { message: string }) => <div className="m-3 rounded-md border border-red-200 bg-red-50 p-3 text-red-700">{message}</div>;

export function Modal({ title, children, onClose, size = 'md' }: { title: string; children: ReactNode; onClose: () => void; size?: 'sm' | 'md' | 'lg' | 'xl' }) {
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [onClose]);
  const width = { sm: 'max-w-md', md: 'max-w-2xl', lg: 'max-w-4xl', xl: 'max-w-6xl' }[size];
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-slate-900/40 p-4">
      <div className={`card my-8 w-full ${width}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3">
          <h2 className="text-base font-semibold">{title}</h2>
          <button onClick={onClose} aria-label="Close" className="text-slate-400 hover:text-slate-700"><X size={18} /></button>
        </div>
        <div className="p-5">{children}</div>
      </div>
    </div>
  );
}

export function PageHeader({ title, children }: { title: string; children?: ReactNode }) {
  return <div className="mb-4 flex flex-wrap items-center justify-between gap-2"><h1 className="text-xl font-semibold">{title}</h1><div className="flex flex-wrap gap-2">{children}</div></div>;
}

const TONES: Record<string, string> = {
  APPROVED: 'bg-blue-100 text-blue-800', RECEIVED: 'bg-emerald-100 text-emerald-800', DELIVERED: 'bg-emerald-100 text-emerald-800', IN_TRANSIT: 'bg-amber-100 text-amber-800',
  PARTIALLY_RECEIVED: 'bg-amber-100 text-amber-800', PARTIALLY_DELIVERED: 'bg-amber-100 text-amber-800', REJECTED: 'bg-red-100 text-red-800', CANCELLED: 'bg-red-100 text-red-800', DISPATCHED: 'bg-indigo-100 text-indigo-800',
};
export const Badge = ({ value, tone }: { value: string; tone?: string }) => <span className={`inline-block rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap ${tone ?? TONES[value] ?? 'bg-slate-100 text-slate-700'}`}>{label(value)}</span>;

// ---- tables ----
export interface Column<T = any> { key: string; label: string; type?: 'money' | 'qty' | 'date' | 'datetime' | 'text'; render?: (row: T) => ReactNode }

export function cell(row: any, c: Column) {
  if (c.render) return c.render(row);
  const v = row[c.key];
  return c.type === 'money' ? money(v) : c.type === 'qty' ? qty(v) : c.type === 'date' ? date(v) : c.type === 'datetime' ? dateTime(v) : v;
}
const right = (c: Column) => (c.type === 'money' || c.type === 'qty' ? 'text-right tabular-nums' : 'text-left');

export function Table({ columns, rows, onRow, empty = 'No records found.', totals }: { columns: Column[]; rows: any[]; onRow?: (row: any) => void; empty?: string; totals?: Record<string, any> }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse">
        <thead><tr className="border-b border-slate-200 bg-slate-50 text-xs text-slate-500 uppercase">{columns.map((c) => <th key={c.key} className={`px-3 py-2 font-semibold whitespace-nowrap ${right(c)}`}>{c.label}</th>)}</tr></thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={r.id ?? i} className={`border-b border-slate-100 hover:bg-slate-50 ${onRow ? 'cursor-pointer' : ''}`} onClick={onRow ? () => onRow(r) : undefined} tabIndex={onRow ? 0 : undefined} onKeyDown={onRow ? (e) => e.key === 'Enter' && onRow(r) : undefined}>
              {columns.map((c) => <td key={c.key} className={`px-3 py-2 ${right(c)}`}>{cell(r, c)}</td>)}
            </tr>
          ))}
          {!rows.length && <tr><td colSpan={columns.length} className="px-3 py-8 text-center text-slate-400">{empty}</td></tr>}
          {totals && rows.length > 0 && <tr className="border-t-2 border-slate-300 bg-slate-50 font-semibold">{columns.map((c, i) => <td key={c.key} className={`px-3 py-2 ${right(c)}`}>{totals[c.key] !== undefined ? cell(totals, { ...c, render: undefined }) : i === 0 ? 'Total' : ''}</td>)}</tr>}
        </tbody>
      </table>
    </div>
  );
}

export interface FilterDef { name: string; label: string; type?: 'select' | 'date'; options?: [string | number, string][] }

/** Server-paginated table with search and filters. `refresh` forces a reload. */
export function ListView({ path, columns, filters = [], onRow, searchable = true, refresh = 0, initial = {} }: {
  path: string; columns: Column[]; filters?: FilterDef[]; onRow?: (row: any) => void; searchable?: boolean; refresh?: number; initial?: Record<string, string>;
}) {
  const [q, setQ] = useState('');
  const [term, setTerm] = useState('');
  const [page, setPage] = useState(1);
  const [values, setValues] = useState<Record<string, string>>(initial);
  const pageSize = 20;
  useEffect(() => { const t = setTimeout(() => { setTerm(q); setPage(1); }, 300); return () => clearTimeout(t); }, [q]);
  const { data, error, loading, reload } = useApi(path + qs({ ...values, q: term, page, pageSize }));
  useEffect(() => { if (refresh) reload(); }, [refresh, reload]);
  const pages = Math.max(1, Math.ceil((data?.total ?? 0) / pageSize));
  return (
    <div className="card">
      {(searchable || filters.length > 0) && (
        <div className="flex flex-wrap items-end gap-3 border-b border-slate-200 p-3">
          {searchable && <div className="relative w-64"><Search size={14} className="absolute top-2.5 left-2.5 text-slate-400" /><input className="input pl-8" placeholder="Search" aria-label="Search" value={q} onChange={(e) => setQ(e.target.value)} /></div>}
          {filters.map((f) => (
            <label key={f.name} className="flex items-center gap-1.5 text-xs text-slate-500">
              {f.label}
              {f.type === 'date'
                ? <input type="date" className="input w-36" value={values[f.name] ?? ''} onChange={(e) => { setValues({ ...values, [f.name]: e.target.value }); setPage(1); }} />
                : <select className="input w-44" value={values[f.name] ?? ''} onChange={(e) => { setValues({ ...values, [f.name]: e.target.value }); setPage(1); }}><option value="">All</option>{f.options?.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>}
            </label>
          ))}
        </div>
      )}
      {error ? <ErrorBox message={error} /> : loading && !data ? <Spinner /> : <Table columns={columns} rows={data?.rows ?? []} onRow={onRow} />}
      <div className="flex items-center justify-between px-3 py-2 text-xs text-slate-500">
        <span>{data?.total ?? 0} record(s){loading && ' · refreshing'}</span>
        <span className="flex items-center gap-2">
          <button className="btn btn-sm" disabled={page <= 1} onClick={() => setPage(page - 1)} aria-label="Previous page"><ChevronLeft size={14} /></button>
          Page {page} of {pages}
          <button className="btn btn-sm" disabled={page >= pages} onClick={() => setPage(page + 1)} aria-label="Next page"><ChevronRight size={14} /></button>
        </span>
      </div>
    </div>
  );
}

// ---- forms ----
export interface FieldDef {
  name: string; label: string; type?: 'text' | 'number' | 'date' | 'select' | 'checkbox' | 'textarea' | 'password' | 'email' | 'time';
  options?: [string | number, string][]; required?: boolean; wide?: boolean; list?: string[]; step?: string; hint?: string;
}

export function Fields({ fields, values, set }: { fields: FieldDef[]; values: Record<string, any>; set: (name: string, value: any) => void }) {
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      {fields.map((f) => {
        const common = { id: `f-${f.name}`, className: 'input', required: f.required, value: values[f.name] ?? '', onChange: (e: any) => set(f.name, e.target.value) };
        if (f.type === 'checkbox') return <label key={f.name} className="flex items-center gap-2 self-end py-1.5"><input type="checkbox" checked={!!values[f.name]} onChange={(e) => set(f.name, e.target.checked)} />{f.label}</label>;
        return (
          <div key={f.name} className={f.wide ? 'sm:col-span-2' : ''}>
            <label className="label" htmlFor={common.id}>{f.label}{f.required && <span className="text-red-500"> *</span>}</label>
            {f.type === 'select' ? <select {...common}><option value="">Select…</option>{f.options?.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
              : f.type === 'textarea' ? <textarea {...common} rows={2} />
              : <input {...common} type={f.type ?? 'text'} step={f.type === 'number' ? f.step ?? 'any' : undefined} min={f.type === 'number' ? 0 : undefined} list={f.list ? `${common.id}-list` : undefined} />}
            {f.list && <datalist id={`${common.id}-list`}>{f.list.map((o) => <option key={o} value={o} />)}</datalist>}
            {f.hint && <p className="mt-1 text-xs text-slate-400">{f.hint}</p>}
          </div>
        );
      })}
    </div>
  );
}

/** Modal with a field-driven form. `onSubmit` may throw; the message is shown and the form stays open. */
export function FormModal({ title, fields, initial = {}, onSubmit, onClose, submitLabel = 'Save', success = 'Saved', size, children }: {
  title: string; fields: FieldDef[]; initial?: Record<string, any>; onSubmit: (v: Record<string, any>) => Promise<unknown>; onClose: () => void;
  submitLabel?: string; success?: string; size?: 'sm' | 'md' | 'lg'; children?: (values: Record<string, any>, set: (n: string, v: any) => void) => ReactNode;
}) {
  const [values, setValues] = useState<Record<string, any>>(initial);
  const { busy, run } = useAction();
  const set = (name: string, value: any) => setValues((v) => ({ ...v, [name]: value }));
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const ok = await run(async () => { await onSubmit(values); return true; }, success);
    if (ok) onClose();
  };
  return (
    <Modal title={title} onClose={onClose} size={size}>
      <form onSubmit={submit}>
        <Fields fields={fields} values={values} set={set} />
        {children?.(values, set)}
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={busy}>{busy && <Loader2 size={14} className="animate-spin" />}{submitLabel}</button>
        </div>
      </form>
    </Modal>
  );
}

/** Blank optional values are left out and numeric fields become numbers. */
export function clean(values: Record<string, any>, fields: FieldDef[]) {
  const out: Record<string, any> = {};
  for (const f of fields) {
    const v = values[f.name];
    if (f.type === 'checkbox') out[f.name] = !!v;
    else if (v === '' || v === undefined || v === null) continue;
    else out[f.name] = f.type === 'number' || (f.type === 'select' && typeof f.options?.[0]?.[0] === 'number') ? Number(v) : v;
  }
  return out;
}

export const post = (path: string, body: unknown = {}) => api(path, { method: 'POST', body });

/** Prints a PDF from an off-screen frame so the user stays on the page. */
function printPdf(url: string) {
  document.getElementById('print-frame')?.remove();
  const frame = document.createElement('iframe');
  frame.id = 'print-frame';
  frame.title = 'Print';
  // Some browsers will not print a `display: none` frame, so it is only made invisible.
  Object.assign(frame.style, { position: 'fixed', width: '0', height: '0', border: '0', visibility: 'hidden' });
  frame.onload = () => { try { frame.contentWindow!.focus(); frame.contentWindow!.print(); } catch { window.open(url, '_blank'); } };
  frame.src = url;
  document.body.appendChild(frame);
}

/** Print and download for the bill served at `/api{path}/pdf`. `compact` is for table rows. */
export function BillButtons({ path, compact = false }: { path: string; compact?: boolean }) {
  const url = `/api${path}/pdf`;
  const size = compact ? 'btn btn-sm' : 'btn';
  return (
    <span className="inline-flex justify-end gap-1" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
      <button type="button" className={size} onClick={() => printPdf(url)} aria-label="Print" title="Print"><Printer size={compact ? 13 : 14} />{!compact && 'Print'}</button>
      <a className={size} href={`${url}?download=1`} aria-label="Download PDF" title="Download PDF"><Download size={compact ? 13 : 14} />{!compact && 'Download'}</a>
    </span>
  );
}

/** Table column holding the print and download buttons for each row. */
export const billColumn = (base: string): Column => ({ key: 'bill', label: 'Bill', render: (r) => <BillButtons path={`${base}/${r.id}`} compact /> });
