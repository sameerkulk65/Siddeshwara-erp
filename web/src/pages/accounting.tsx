import { Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { api, money, todayIso, useApi, useSession, useWarehouses } from '../lib';
import { Badge, clean, ErrorBox, FormModal, ListView, PageHeader, post, Spinner, Table, type FieldDef } from '../ui';

const TYPES: [string, string][] = ['ASSET', 'LIABILITY', 'EQUITY', 'INCOME', 'EXPENSE'].map((t) => [t, t[0] + t.slice(1).toLowerCase()]);
const accountFields: FieldDef[] = [
  { name: 'code', label: 'Code (4 to 6 digits)', required: true }, { name: 'name', label: 'Name', required: true }, { name: 'type', label: 'Type', type: 'select', options: TYPES, required: true },
  { name: 'isCash', label: 'Cash account', type: 'checkbox' }, { name: 'isBank', label: 'Bank account', type: 'checkbox' }, { name: 'active', label: 'Active', type: 'checkbox' },
];

export function Accounts() {
  const { can } = useSession();
  const { data, error, reload } = useApi<any[]>('/accounting/accounts');
  const [editing, setEditing] = useState<any>(null);
  if (error) return <ErrorBox message={error} />;
  if (!data) return <Spinner />;
  return (
    <>
      <PageHeader title="Chart of accounts">{can('accounting.manage') && <button className="btn btn-primary" onClick={() => setEditing({ active: true })}><Plus size={15} />Add account</button>}</PageHeader>
      <div className="card"><Table rows={data} columns={[
        { key: 'code', label: 'Code' }, { key: 'name', label: 'Account' }, { key: 'type', label: 'Type', render: (a) => <Badge value={a.type} /> }, { key: 'balance', label: 'Balance', type: 'money' },
        { key: 'kind', label: '', render: (a) => (a.system ? <span className="text-xs text-slate-400">System</span> : can('accounting.manage') && <button className="btn btn-sm" onClick={() => setEditing(a)}>Edit</button>) },
      ]} /></div>
      {editing && <FormModal title={editing.id ? 'Edit account' : 'Add account'} fields={accountFields} initial={editing} onClose={() => setEditing(null)}
        onSubmit={async (v) => { await api(editing.id ? `/accounting/accounts/${editing.id}` : '/accounting/accounts', { method: editing.id ? 'PUT' : 'POST', body: clean(v, accountFields) }); reload(); }} />}
    </>
  );
}

export function Journals() {
  const { can } = useSession();
  const accounts = useApi<any[]>('/accounting/accounts');
  const [creating, setCreating] = useState(false);
  const [viewing, setViewing] = useState<any>(null);
  const [refresh, setRefresh] = useState(0);
  const blank = () => ({ accountId: '', debit: '', credit: '' });
  const manual = (accounts.data ?? []).filter((a) => a.active && !a.control);
  return (
    <>
      <PageHeader title="Journal entries">{can('accounting.manage') && <button className="btn btn-primary" onClick={() => setCreating(true)}><Plus size={15} />Manual entry</button>}</PageHeader>
      <ListView path="/accounting/journals" refresh={refresh} onRow={setViewing} filters={[{ name: 'from', label: 'From', type: 'date' }, { name: 'to', label: 'To', type: 'date' }]}
        columns={[{ key: 'number', label: 'Voucher' }, { key: 'date', label: 'Date', type: 'date' }, { key: 'narration', label: 'Narration' }, { key: 'refType', label: 'Source', render: (r) => <Badge value={r.refType} /> }, { key: 'amount', label: 'Amount', type: 'money' }, { key: 'createdByName', label: 'By' }]} />
      {viewing && (
        <FormModal title={`${viewing.number}: ${viewing.narration}`} fields={[]} size="lg" submitLabel="Close" success="Closed" onClose={() => setViewing(null)} onSubmit={async () => {}}>
          {() => <Table rows={viewing.lines} totals={{ debit: viewing.amount, credit: viewing.amount }} columns={[{ key: 'account', label: 'Account', render: (l) => `${l.account.code} ${l.account.name}` }, { key: 'debit', label: 'Debit', type: 'money' }, { key: 'credit', label: 'Credit', type: 'money' }]} />}
        </FormModal>
      )}
      {creating && (
        <FormModal title="Manual journal entry" size="lg" initial={{ date: todayIso(), lines: [blank(), blank()] }} submitLabel="Post entry" success="Journal posted" onClose={() => setCreating(false)}
          fields={[{ name: 'date', label: 'Date', type: 'date', required: true }, { name: 'narration', label: 'Narration', required: true }]}
          onSubmit={async (v) => { await post('/accounting/journals', { date: v.date, narration: v.narration, lines: v.lines.filter((l: any) => l.accountId).map((l: any) => ({ accountId: Number(l.accountId), debit: Number(l.debit || 0), credit: Number(l.credit || 0) })) }); setRefresh((n) => n + 1); }}>
          {(v, set) => {
            const total = (k: string) => v.lines.reduce((a: number, l: any) => a + Number(l[k] || 0), 0);
            const update = (i: number, patch: object) => set('lines', v.lines.map((l: any, j: number) => (j === i ? { ...l, ...patch } : l)));
            return (
              <div className="mt-4">
                {v.lines.map((l: any, i: number) => (
                  <div key={i} className="mb-2 flex gap-2">
                    <select className="input" aria-label="Account" value={l.accountId} onChange={(e) => update(i, { accountId: e.target.value })}><option value="">Account…</option>{manual.map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}</select>
                    <input className="input w-32" type="number" min="0" step="0.01" placeholder="Debit" aria-label="Debit" value={l.debit} onChange={(e) => update(i, { debit: e.target.value, credit: '' })} />
                    <input className="input w-32" type="number" min="0" step="0.01" placeholder="Credit" aria-label="Credit" value={l.credit} onChange={(e) => update(i, { credit: e.target.value, debit: '' })} />
                    <button type="button" className="btn btn-sm" aria-label="Remove line" disabled={v.lines.length <= 2} onClick={() => set('lines', v.lines.filter((_: any, j: number) => j !== i))}><Trash2 size={13} /></button>
                  </div>
                ))}
                <div className="flex items-center justify-between"><button type="button" className="btn btn-sm" onClick={() => set('lines', [...v.lines, blank()])}><Plus size={13} />Add line</button>
                  <span className={Math.abs(total('debit') - total('credit')) < 0.005 ? 'text-emerald-700' : 'text-red-600'}>Debit {money(total('debit'))} · Credit {money(total('credit'))}</span></div>
              </div>
            );
          }}
        </FormModal>
      )}
    </>
  );
}

export function Expenses() {
  const { can, user } = useSession();
  const { mine } = useWarehouses();
  const meta = useApi<any[]>(user.allWarehouses ? '/accounting/accounts' : null);
  const [creating, setCreating] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const pick = (f: (a: any) => boolean): [number, string][] => (meta.data ?? []).filter((a) => a.active && f(a)).map((a) => [a.id, a.name]);
  const fields: FieldDef[] = [
    { name: 'date', label: 'Date', type: 'date', required: true }, { name: 'accountId', label: 'Expense head', type: 'select', options: pick((a) => a.type === 'EXPENSE' && !a.system), required: true },
    { name: 'paidFromId', label: 'Paid from', type: 'select', options: pick((a) => a.isCash || a.isBank), required: true }, { name: 'amount', label: 'Amount paid (incl. GST)', type: 'number', required: true },
    { name: 'inputGst', label: 'Claimable GST in that amount', type: 'number' }, { name: 'warehouseId', label: 'Warehouse', type: 'select', options: mine.map((w) => [w.id, w.name]) },
    { name: 'vendor', label: 'Paid to' }, { name: 'notes', label: 'Notes' },
  ];
  return (
    <>
      <PageHeader title="Expenses">{can('expense.manage') && user.allWarehouses && <button className="btn btn-primary" onClick={() => setCreating(true)}><Plus size={15} />Record expense</button>}</PageHeader>
      <ListView path="/accounting/expenses" refresh={refresh} filters={[{ name: 'warehouseId', label: 'Warehouse', type: 'select', options: mine.map((w) => [w.id, w.name]) }, { name: 'from', label: 'From', type: 'date' }, { name: 'to', label: 'To', type: 'date' }]}
        columns={[{ key: 'number', label: 'Voucher' }, { key: 'date', label: 'Date', type: 'date' }, { key: 'accountName', label: 'Head' }, { key: 'vendor', label: 'Paid to' }, { key: 'paidFromName', label: 'From' }, { key: 'warehouseName', label: 'Warehouse' }, { key: 'inputGst', label: 'GST', type: 'money' }, { key: 'amount', label: 'Amount', type: 'money' }]} />
      {creating && <FormModal title="Record expense" fields={fields} initial={{ date: todayIso() }} success="Expense recorded" onClose={() => setCreating(false)}
        onSubmit={async (v) => { await post('/accounting/expenses', clean(v, fields)); setRefresh((n) => n + 1); }} />}
    </>
  );
}
