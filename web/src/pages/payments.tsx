import { MessageCircle, Phone, Plus } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { date, money, todayIso, useApi, useSession, useWarehouses } from '../lib';
import { Badge, FormModal, ListView, Modal, PageHeader, post, useAction, useUi, billColumn } from '../ui';
import { METHODS } from './sales';

function NewPayment({ direction, partyId: preset, onClose, onDone }: { direction: 'IN' | 'OUT'; partyId?: string; onClose: () => void; onDone: () => void }) {
  const parties = useApi(`/${direction === 'IN' ? 'retailers' : 'suppliers'}?pageSize=500`);
  const { mine } = useWarehouses();
  const { user } = useSession();
  const [f, setF] = useState({ partyId: preset ?? '', date: todayIso(), method: 'CASH', amount: '', reference: '', notes: '', warehouseId: '', auto: true });
  const [alloc, setAlloc] = useState<Record<number, string>>({});
  const open = useApi<any[]>(f.partyId ? `/payments/open-invoices?direction=${direction}&partyId=${f.partyId}` : null);
  const { busy, run } = useAction();
  const set = (p: Partial<typeof f>) => setF((x) => ({ ...x, ...p }));
  useEffect(() => { if (!user.allWarehouses && mine.length && !f.warehouseId) set({ warehouseId: String(mine[0].id) }); }, [mine.length]);
  const allocated = Object.values(alloc).reduce((a, v) => a + Number(v || 0), 0);
  const due = (open.data ?? []).reduce((a, i) => a + Number(i.balance), 0);
  const party = direction === 'IN' ? 'Retailer' : 'Supplier';
  return (
    <Modal title={direction === 'IN' ? 'Receive payment from retailer' : 'Pay supplier'} size="lg" onClose={onClose}>
      <form onSubmit={(e) => {
        e.preventDefault();
        run(async () => {
          await post('/payments', { direction, partyId: Number(f.partyId), date: f.date, method: f.method, amount: Number(f.amount), reference: f.reference || undefined, notes: f.notes || undefined, warehouseId: f.warehouseId ? Number(f.warehouseId) : undefined, autoAllocate: f.auto, allocations: f.auto ? undefined : Object.entries(alloc).map(([k, v]) => ({ invoiceId: Number(k), amount: Number(v || 0) })) });
          onDone(); onClose();
        }, 'Payment recorded');
      }}>
        <div className="grid gap-3 sm:grid-cols-3">
          <label><span className="label">{party} *</span><select className="input" required value={f.partyId} onChange={(e) => { set({ partyId: e.target.value }); setAlloc({}); }}><option value="">Select…</option>{parties.data?.rows.map((p: any) => <option key={p.id} value={p.id}>{p.shopName ?? p.name}</option>)}</select></label>
          <label><span className="label">Amount (₹) *</span><input className="input" type="number" step="0.01" min="0.01" required value={f.amount} onChange={(e) => set({ amount: e.target.value })} /></label>
          <label><span className="label">Date</span><input className="input" type="date" required max={todayIso()} value={f.date} onChange={(e) => set({ date: e.target.value })} /></label>
          <label><span className="label">Method</span><select className="input" value={f.method} onChange={(e) => set({ method: e.target.value })}>{METHODS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
          <label><span className="label">Reference{f.method !== 'CASH' && ' *'}</span><input className="input" required={f.method !== 'CASH'} value={f.reference} onChange={(e) => set({ reference: e.target.value })} /></label>
          <label><span className="label">Warehouse</span><select className="input" value={f.warehouseId} onChange={(e) => set({ warehouseId: e.target.value })}>{user.allWarehouses && <option value="">Company level</option>}{mine.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select></label>
          <label className="sm:col-span-3"><span className="label">Notes</span><input className="input" value={f.notes} onChange={(e) => set({ notes: e.target.value })} /></label>
        </div>
        {f.partyId && (
          <div className="mt-4">
            <div className="flex items-center justify-between"><span className="font-medium">Open invoices: {money(due)}</span><label className="flex items-center gap-2"><input type="checkbox" checked={f.auto} onChange={(e) => set({ auto: e.target.checked })} />Settle oldest first</label></div>
            {!f.auto && open.data?.map((i) => (
              <label key={i.id} className="mt-2 flex items-center justify-between gap-3 border-b border-slate-100 pb-2"><span>{i.number} <span className="text-xs text-slate-400">due {date(i.dueDate)} · balance {money(i.balance)}</span></span>
                <input className="input w-32" type="number" step="0.01" min="0" max={Number(i.balance)} value={alloc[i.id] ?? ''} onChange={(e) => setAlloc({ ...alloc, [i.id]: e.target.value })} /></label>
            ))}
            {!f.auto && <p className="mt-2 text-xs text-slate-500">Allocated {money(allocated)}. Anything unallocated is kept as an advance.</p>}
          </div>
        )}
        <div className="mt-5 flex justify-end gap-2"><button type="button" className="btn" onClick={onClose}>Cancel</button><button className="btn btn-primary" disabled={busy}>Record payment</button></div>
      </form>
    </Modal>
  );
}

export function Payments() {
  const { can } = useSession();
  const { confirm } = useUi();
  const { run, busy } = useAction();
  const [params, setParams] = useSearchParams();
  const [creating, setCreating] = useState<{ direction: 'IN' | 'OUT'; partyId?: string } | null>(null);
  const [refunding, setRefunding] = useState<any>(null);
  const [reversing, setReversing] = useState<any>(null);
  const [refresh, setRefresh] = useState(0);
  const done = () => setRefresh((n) => n + 1);
  useEffect(() => {
    const r = params.get('retailerId'), s = params.get('supplierId');
    if (r && can('payment.receive')) setCreating({ direction: 'IN', partyId: r });
    else if (s && can('payment.pay')) setCreating({ direction: 'OUT', partyId: s });
    if (r || s) setParams({}, { replace: true });
  }, []);
  const mayChange = (p: any) => can(p.direction === 'IN' ? 'payment.receive' : 'payment.pay') && !p.reversedAt;
  return (
    <>
      <PageHeader title="Payments">
        {can('payment.receive') && <button className="btn btn-primary" onClick={() => setCreating({ direction: 'IN' })}><Plus size={15} />Receive payment</button>}
        {can('payment.pay') && <button className="btn" onClick={() => setCreating({ direction: 'OUT' })}><Plus size={15} />Pay supplier</button>}
      </PageHeader>
      <ListView path="/payments" refresh={refresh} filters={[{ name: 'status', label: 'Type', type: 'select', options: [['IN', 'Receipts'], ['OUT', 'Supplier payments']] }, { name: 'from', label: 'From', type: 'date' }, { name: 'to', label: 'To', type: 'date' }]} columns={[
        { key: 'number', label: 'Voucher' }, { key: 'date', label: 'Date', type: 'date' }, { key: 'party', label: 'Party', render: (r) => r.retailerName ?? r.supplierName },
        { key: 'method', label: 'Method', render: (r) => `${r.method}${r.reference ? ` · ${r.reference}` : ''}` }, { key: 'amount', label: 'Amount', type: 'money' }, { key: 'unallocated', label: 'Advance left', type: 'money' },
        { key: 'state', label: '', render: (r) => r.reversedAt ? <Badge value="Reversed" tone="bg-red-100 text-red-800" /> : <Badge value={r.direction === 'IN' ? 'Receipt' : 'Payment'} /> },
        billColumn('/payments'),
        { key: 'act', label: '', render: (r) => (
          <div className="flex justify-end gap-1">
            {mayChange(r) && Number(r.unallocated) > 0 && <>
              <button className="btn btn-sm" disabled={busy} onClick={async () => { if (await confirm('Allocate advance', `Apply the ${money(r.unallocated)} advance to the oldest open invoices?`)) run(async () => { await post(`/payments/${r.id}/allocate`); done(); }, 'Advance allocated'); }}>Allocate</button>
              <button className="btn btn-sm" onClick={() => setRefunding(r)}>Refund</button>
            </>}
            {mayChange(r) && can('accounting.manage') && <button className="btn btn-sm" onClick={() => setReversing(r)}>Reverse</button>}
          </div>
        ) },
      ]} />
      {creating && <NewPayment {...creating} onClose={() => setCreating(null)} onDone={done} />}
      {refunding && <FormModal title={`Refund advance on ${refunding.number}`} initial={{ amount: Number(refunding.unallocated), method: 'CASH', date: todayIso() }} success="Refund recorded" onClose={() => setRefunding(null)}
        fields={[{ name: 'amount', label: 'Amount', type: 'number', required: true }, { name: 'method', label: 'Method', type: 'select', options: METHODS, required: true }, { name: 'date', label: 'Date', type: 'date', required: true }]}
        onSubmit={async (v) => { await post(`/payments/${refunding.id}/refund`, { amount: Number(v.amount), method: v.method, date: v.date }); done(); }} />}
      {reversing && <FormModal title={`Reverse ${reversing.number}`} size="sm" submitLabel="Reverse payment" success="Payment reversed" onClose={() => setReversing(null)}
        fields={[{ name: 'reason', label: 'Reason (for example, cheque bounced)', required: true, wide: true }]}
        onSubmit={async (v) => { await post(`/payments/${reversing.id}/reverse`, { reason: v.reason }); done(); }} />}
    </>
  );
}

export function Reminders() {
  const { run } = useAction();
  const [refresh, setRefresh] = useState(0);
  const log = (r: any, channel: string) => run(async () => { await post('/reminders', { retailerId: r.retailerId, channel, message: r.message }); setRefresh((n) => n + 1); }, 'Reminder logged');
  const phone = (p: string) => { const d = p.replace(/\D/g, ''); return d.length === 10 ? `91${d}` : d; };
  return (
    <>
      <PageHeader title="Payment reminders" />
      <ListView path="/reminders" refresh={refresh} columns={[
        { key: 'shopName', label: 'Retailer' }, { key: 'ownerName', label: 'Owner' }, { key: 'phone', label: 'Phone' }, { key: 'overdue', label: 'Overdue', type: 'money' }, { key: 'oldestDue', label: 'Oldest due', type: 'date' },
        { key: 'invoices', label: 'Invoices', render: (r) => r.invoices.join(', ') }, { key: 'lastReminded', label: 'Last reminded', type: 'datetime' },
        { key: 'act', label: '', render: (r) => (
          <div className="flex justify-end gap-1">
            <a className="btn btn-sm" target="_blank" rel="noreferrer" href={`https://wa.me/${phone(r.phone)}?text=${encodeURIComponent(r.message)}`} onClick={() => log(r, 'WHATSAPP')}><MessageCircle size={13} />WhatsApp</a>
            <button className="btn btn-sm" onClick={() => log(r, 'PHONE')}><Phone size={13} />Log call</button>
          </div>
        ) },
      ]} />
    </>
  );
}
