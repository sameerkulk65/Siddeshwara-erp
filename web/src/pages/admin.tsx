import { DatabaseBackup, Plus } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, dateTime, label, STATES, useApi, useSession, useWarehouses } from '../lib';
import { Badge, clean, ErrorBox, Fields, FormModal, ListView, PageHeader, post, Spinner, Table, useAction, useUi, type FieldDef } from '../ui';

const ROLES = ['SUPER_ADMIN', 'ADMIN', 'WAREHOUSE_MANAGER', 'PURCHASE_MANAGER', 'INVENTORY_MANAGER', 'SALES_MANAGER', 'SALES_EXECUTIVE', 'BILLING_OPERATOR', 'ACCOUNTANT', 'DELIVERY_EXECUTIVE'];

export function UsersPage() {
  const { all } = useWarehouses();
  const [editing, setEditing] = useState<any>(null);
  const [refresh, setRefresh] = useState(0);
  const fields: FieldDef[] = [
    { name: 'name', label: 'Name', required: true }, { name: 'email', label: 'Email', type: 'email', required: true },
    { name: 'role', label: 'Role', type: 'select', required: true, options: ROLES.map((r) => [r, label(r)]) },
    { name: 'password', label: editing?.id ? 'New password (blank keeps current)' : 'Password', type: 'password', required: !editing?.id, hint: 'At least 8 characters with letters and numbers' },
    { name: 'active', label: 'Active', type: 'checkbox' }, { name: 'allWarehouses', label: 'Access all warehouses', type: 'checkbox' },
  ];
  return (
    <>
      <PageHeader title="Users"><button className="btn btn-primary" onClick={() => setEditing({ active: true, allWarehouses: false, warehouseIds: [] })}><Plus size={15} />Add user</button></PageHeader>
      <ListView path="/admin/users" refresh={refresh} columns={[
        { key: 'name', label: 'Name' }, { key: 'email', label: 'Email' }, { key: 'role', label: 'Role', render: (u) => <Badge value={u.role} /> },
        { key: 'w', label: 'Warehouses', render: (u) => (u.allWarehouses || u.role === 'SUPER_ADMIN' ? 'All' : all.filter((w) => u.warehouseIds.includes(w.id)).map((w) => w.name).join(', ') || 'None') },
        { key: 'active', label: 'Status', render: (u) => (u.active ? 'Active' : 'Disabled') }, { key: 'lastLoginAt', label: 'Last sign-in', type: 'datetime' },
        { key: 'edit', label: '', render: (u) => <button className="btn btn-sm" onClick={() => setEditing(u)}>Edit</button> },
      ]} />
      {editing && (
        <FormModal title={editing.id ? 'Edit user' : 'Add user'} fields={fields} initial={editing} onClose={() => setEditing(null)}
          onSubmit={async (v) => { await api(editing.id ? `/admin/users/${editing.id}` : '/admin/users', { method: editing.id ? 'PUT' : 'POST', body: { ...clean(v, fields), warehouseIds: v.warehouseIds ?? [] } }); setRefresh((n) => n + 1); }}>
          {(v, set) => !v.allWarehouses && (
            <fieldset className="mt-3"><legend className="label">Assigned warehouses</legend>
              <div className="flex flex-wrap gap-4">{all.map((w) => <label key={w.id} className="flex items-center gap-2"><input type="checkbox" checked={v.warehouseIds?.includes(w.id)} onChange={(e) => set('warehouseIds', e.target.checked ? [...(v.warehouseIds ?? []), w.id] : v.warehouseIds.filter((x: number) => x !== w.id))} />{w.name}</label>)}</div>
            </fieldset>
          )}
        </FormModal>
      )}
    </>
  );
}

export function Roles() {
  const { user } = useSession();
  const { data, error, reload } = useApi('/admin/roles');
  const [role, setRole] = useState('ADMIN');
  const [picked, setPicked] = useState<string[]>([]);
  const { busy, run } = useAction();
  useEffect(() => { if (data) setPicked(data.roles.find((r: any) => r.role === role).permissions); }, [data, role]);
  if (error) return <ErrorBox message={error} />;
  if (!data) return <Spinner />;
  const locked = role === 'SUPER_ADMIN' || role === user.role;
  const groups = [...new Set(data.permissions.map((p: string) => p.split('.')[0]))] as string[];
  return (
    <>
      <PageHeader title="Role permissions">
        <select className="input w-56" aria-label="Role" value={role} onChange={(e) => setRole(e.target.value)}>{ROLES.map((r) => <option key={r} value={r}>{label(r)}</option>)}</select>
        <button className="btn" disabled={locked} onClick={() => setPicked(data.defaults[role])}>Restore defaults</button>
        <button className="btn btn-primary" disabled={locked || busy} onClick={() => run(async () => { await api(`/admin/roles/${role}`, { method: 'PUT', body: { permissions: picked } }); reload(); }, 'Permissions saved')}>Save</button>
      </PageHeader>
      {locked && <p className="mb-3 text-slate-500">{role === 'SUPER_ADMIN' ? 'Super Admin always has every permission.' : 'You cannot change your own role.'}</p>}
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {groups.map((g) => (
          <fieldset key={g} className="card p-3"><legend className="sr-only">{g}</legend><div className="mb-1 font-semibold capitalize">{g}</div>
            {data.permissions.filter((p: string) => p.startsWith(`${g}.`)).map((p: string) => <label key={p} className="flex items-center gap-2 py-0.5"><input type="checkbox" disabled={locked} checked={picked.includes(p)} onChange={(e) => setPicked(e.target.checked ? [...picked, p] : picked.filter((x) => x !== p))} />{p.split('.')[1].replaceAll('_', ' ')}</label>)}
          </fieldset>
        ))}
      </div>
    </>
  );
}

const SECTIONS: { key: string; title: string; note?: string; fields: FieldDef[] }[] = [
  { key: 'company', title: 'Company profile', fields: [
    { name: 'name', label: 'Company name', required: true }, { name: 'gstin', label: 'GSTIN' }, { name: 'stateCode', label: 'State', type: 'select', options: STATES.map(([c, n]) => [c, `${n} (${c})`]), required: true },
    { name: 'phone', label: 'Phone' }, { name: 'email', label: 'Email' }, { name: 'city', label: 'City' }, { name: 'address', label: 'Address (include PIN code)', type: 'textarea', wide: true }, { name: 'bankDetails', label: 'Bank details on invoice', wide: true }, { name: 'upiId', label: 'UPI ID' } ] },
  { key: 'invoice', title: 'Invoice configuration', note: 'The financial year runs from April to March; each year starts a new number series.', fields: [
    { name: 'prefix', label: 'Invoice prefix (up to 4)', required: true }, { name: 'terms', label: 'Terms', type: 'textarea', wide: true }, { name: 'footer', label: 'Footer', wide: true }, { name: 'priceInclusive', label: 'Rates include GST by default', type: 'checkbox' }, { name: 'roundOff', label: 'Round totals to the nearest rupee', type: 'checkbox' } ] },
  { key: 'gst', title: 'GST configuration', note: 'Confirm rates and thresholds with your tax adviser; they change by government notification.', fields: [
    { name: 'rates', label: 'Enabled GST rates (comma separated)', required: true, wide: true }, { name: 'eWayBillThreshold', label: 'E-way bill threshold (₹)', type: 'number', required: true }, { name: 'eInvoiceEnabled', label: 'E-invoicing applies to this business', type: 'checkbox' } ] },
  { key: 'inventory', title: 'Warehouse and stock', note: 'Warehouses themselves are managed under Masters, Warehouses.', fields: [{ name: 'expiryAlertDays', label: 'Warn about expiry this many days ahead', type: 'number', required: true }] },
  { key: 'backup', title: 'Database backup', fields: [{ name: 'enabled', label: 'Run a daily backup', type: 'checkbox' }, { name: 'time', label: 'Time (IST)', type: 'time', required: true }, { name: 'retentionDays', label: 'Keep backups for (days)', type: 'number', required: true }] },
];

function Section({ section, initial }: { section: (typeof SECTIONS)[number]; initial: any }) {
  const [values, setValues] = useState<Record<string, any>>({ ...initial, ...(initial.rates ? { rates: initial.rates.join(', ') } : {}) });
  const { busy, run } = useAction();
  return (
    <form className="card p-4" onSubmit={(e) => {
      e.preventDefault();
      const body: any = {};
      for (const f of section.fields) body[f.name] = f.type === 'number' ? Number(values[f.name]) : f.type === 'checkbox' ? !!values[f.name] : values[f.name] ?? '';
      if (section.key === 'gst') body.rates = String(values.rates).split(',').map((x) => x.trim()).filter(Boolean).map(Number);
      run(() => api('/admin/settings', { method: 'PUT', body: { [section.key]: body } }), `${section.title} saved`);
    }}>
      <h2 className="font-semibold">{section.title}</h2>
      {section.note && <p className="mb-2 text-xs text-slate-500">{section.note}</p>}
      <div className="mt-3"><Fields fields={section.fields} values={values} set={(n, v) => setValues((x) => ({ ...x, [n]: v }))} /></div>
      <div className="mt-4 flex justify-end"><button className="btn btn-primary" disabled={busy}>Save</button></div>
    </form>
  );
}

export function SettingsPage() {
  const { data, error } = useApi('/admin/settings');
  const backups = useApi<any[]>('/admin/backups');
  const { busy, run } = useAction();
  const { confirm } = useUi();
  if (error) return <ErrorBox message={error} />;
  if (!data) return <Spinner />;
  return (
    <>
      <PageHeader title="Settings" />
      <div className="grid gap-4 xl:grid-cols-2">
        {SECTIONS.map((s) => <Section key={s.key} section={s} initial={data[s.key]} />)}
        <div className="card">
          <div className="flex items-center justify-between border-b p-3"><h2 className="font-semibold">Backups</h2>
            <button className="btn btn-primary" disabled={busy} onClick={async () => { if (await confirm('Back up now', 'Create a database backup now?')) run(async () => { await post('/admin/backups'); backups.reload(); }, 'Backup created'); }}><DatabaseBackup size={14} />{busy ? 'Backing up…' : 'Back up now'}</button>
          </div>
          <Table rows={backups.data ?? []} empty="No backups yet." columns={[{ key: 'name', label: 'File', render: (b) => <a className="text-indigo-600 underline" href={`/api/admin/backups/${b.name}`}>{b.name}</a> }, { key: 'size', label: 'Size', render: (b) => `${(b.size / 1024 / 1024).toFixed(2)} MB` }, { key: 'createdAt', label: 'Created', render: (b) => dateTime(b.createdAt) }]} />
        </div>
      </div>
    </>
  );
}

export function AuditLog() {
  return (
    <>
      <PageHeader title="Audit log" />
      <ListView path="/admin/audit" filters={[{ name: 'from', label: 'From', type: 'date' }, { name: 'to', label: 'To', type: 'date' }]} columns={[
        { key: 'createdAt', label: 'When', type: 'datetime' }, { key: 'userName', label: 'User' }, { key: 'action', label: 'Action' }, { key: 'entity', label: 'Area' }, { key: 'entityId', label: 'Record' },
        { key: 'details', label: 'Details', render: (a) => a.details && <code className="block max-w-md truncate text-xs" title={JSON.stringify(a.details)}>{JSON.stringify(a.details)}</code> }, { key: 'ip', label: 'IP' },
      ]} />
    </>
  );
}
