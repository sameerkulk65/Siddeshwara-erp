import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';

// ---- API ----
export class ApiError extends Error { constructor(message: string, public status: number) { super(message); } }

export async function api<T = any>(path: string, options: { method?: string; body?: unknown; form?: FormData } = {}): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method: options.method ?? (options.body || options.form ? 'POST' : 'GET'), credentials: 'same-origin',
    headers: options.body ? { 'Content-Type': 'application/json' } : undefined,
    body: options.form ?? (options.body ? JSON.stringify(options.body) : undefined),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && path !== '/auth/me' && path !== '/auth/login') window.dispatchEvent(new Event('erp:signed-out'));
    throw new ApiError(data.error ?? `Request failed (${res.status})`, res.status);
  }
  return data as T;
}

export const qs = (params: Record<string, any>) => {
  const s = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== '' && v !== undefined && v !== null).map(([k, v]) => [k, String(v)]));
  return s.size ? `?${s}` : '';
};

/** Loads a GET endpoint and reloads when the path changes. */
export function useApi<T = any>(path: string | null) {
  const [data, setData] = useState<T | undefined>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    if (!path) { setData(undefined); return; }
    let live = true;
    setLoading(true); setError('');
    api<T>(path).then((d) => live && setData(d)).catch((e) => live && setError(e.message)).finally(() => live && setLoading(false));
    return () => { live = false; };
  }, [path, version]);
  return { data, error, loading, reload: useCallback(() => setVersion((v) => v + 1), []) };
}

// ---- formatting ----
export const money = (v: any) => (v === undefined || v === null || v === '' ? '' : `${Number(v) < 0 ? '-' : ''}₹${Math.abs(Number(v)).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
export const qty = (v: any) => (v === undefined || v === null || v === '' ? '' : Number(v).toLocaleString('en-IN', { maximumFractionDigits: 3 }));
export const date = (v: any) => (v ? new Date(v).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }) : '');
export const dateTime = (v: any) => (v ? new Date(v).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) : '');
export const todayIso = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
export const label = (s: string) => s.replaceAll('_', ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase());

export const STATES: [string, string][] = [
  ['01', 'Jammu and Kashmir'], ['02', 'Himachal Pradesh'], ['03', 'Punjab'], ['04', 'Chandigarh'], ['05', 'Uttarakhand'], ['06', 'Haryana'], ['07', 'Delhi'], ['08', 'Rajasthan'], ['09', 'Uttar Pradesh'], ['10', 'Bihar'], ['11', 'Sikkim'], ['12', 'Arunachal Pradesh'], ['13', 'Nagaland'], ['14', 'Manipur'], ['15', 'Mizoram'], ['16', 'Tripura'], ['17', 'Meghalaya'], ['18', 'Assam'], ['19', 'West Bengal'], ['20', 'Jharkhand'], ['21', 'Odisha'], ['22', 'Chhattisgarh'], ['23', 'Madhya Pradesh'], ['24', 'Gujarat'], ['26', 'Dadra, Nagar Haveli, Daman and Diu'], ['27', 'Maharashtra'], ['29', 'Karnataka'], ['30', 'Goa'], ['31', 'Lakshadweep'], ['32', 'Kerala'], ['33', 'Tamil Nadu'], ['34', 'Puducherry'], ['35', 'Andaman and Nicobar'], ['36', 'Telangana'], ['37', 'Andhra Pradesh'], ['38', 'Ladakh'],
];

// ---- session ----
export interface User { id: number; name: string; email: string; role: string; allWarehouses: boolean; warehouseIds: number[]; permissions: string[] }
const Session = createContext<{ user: User; can: (...p: string[]) => boolean; signOut: () => void } | null>(null);
export const useSession = () => useContext(Session)!;
export function SessionProvider({ user, signOut, children }: { user: User; signOut: () => void; children: ReactNode }) {
  return <Session.Provider value={{ user, signOut, can: (...p) => p.some((x) => user.permissions.includes(x)) }}>{children}</Session.Provider>;
}

export interface Warehouse { id: number; name: string; code: string; active: boolean; accessible: boolean; stateCode: string }
export function useWarehouses() {
  const { data } = useApi<{ rows: Warehouse[] }>('/warehouses?pageSize=500');
  const all = data?.rows ?? [];
  return { all, mine: all.filter((w) => w.accessible && w.active) };
}

/** Registration numbers of the business's own vehicles, offered as suggestions wherever one is typed. */
export function useVehicleNumbers(): string[] {
  const { data } = useApi<{ rows: { number: string }[] }>('/vehicles?status=active&pageSize=500');
  return data?.rows.map((v) => v.number) ?? [];
}
