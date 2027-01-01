import { BarChart3, Bell, BookOpen, Boxes, Building2, ClipboardList, FileMinus, FileText, IndianRupee, KeyRound, LayoutDashboard, LogOut, Menu, Package, PackageCheck, Receipt, Settings, ShieldCheck, ShoppingCart, Store, Truck, Undo2, Users, ArrowLeftRight, type LucideIcon } from 'lucide-react';
import { lazy, Suspense, useEffect, useState, type ComponentType } from 'react';
import { NavLink, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { BRAND, LOCATIONS, TAGLINE } from './brand';
import { api, label, SessionProvider, useSession, type User } from './lib';
import { Accounts, Expenses, Journals } from './pages/accounting';
import { AuditLog, Roles, SettingsPage, UsersPage } from './pages/admin';
import Dashboard from './pages/Dashboard';
import { Inventory, TransferDetail, Transfers, NewTransfer } from './pages/inventory';
import { Products, RetailerDetail, Retailers, Suppliers, Vehicles, Warehouses } from './pages/masters';
import { Payments, Reminders } from './pages/payments';
import { Grns, NewPurchaseOrder, PurchaseInvoiceDetail, PurchaseInvoices, PurchaseOrderDetail, PurchaseOrders, PurchaseReturns } from './pages/purchases';
import Reports from './pages/Reports';
import { CreditNotes, Deliveries, InvoiceDetail, NewSale, SalesHistory } from './pages/sales';
import { FormModal, Spinner } from './ui';

// The 3D library is large, so it loads only when a scene is shown.
const WarehouseScene = lazy(() => import('./three/WarehouseScene'));
const LOGIN_SITES = LOCATIONS.map((name, i) => ({ name, level: [1, 0.65, 0.45][i], fleet: [['LORRY', 'LORRY', 'TEMPO'], ['MINI_TRUCK', 'THREE_WHEELER'], ['LORRY', 'PICKUP']][i] }));

interface NavItem { to: string; title: string; icon: LucideIcon; page: ComponentType; needs: string[]; group: string; companyWide?: boolean }
const NAV: NavItem[] = [
  { to: '/', title: 'Dashboard', icon: LayoutDashboard, page: Dashboard, needs: ['dashboard.view'], group: '' },
  { to: '/sales/new', title: 'New sale', icon: Receipt, page: NewSale, needs: ['sales.create'], group: 'Sales' },
  { to: '/sales', title: 'Sales invoices', icon: FileText, page: SalesHistory, needs: ['sales.view'], group: 'Sales' },
  { to: '/credit-notes', title: 'Credit notes', icon: FileMinus, page: CreditNotes, needs: ['sales.view'], group: 'Sales' },
  { to: '/deliveries', title: 'Deliveries', icon: Truck, page: Deliveries, needs: ['delivery.view'], group: 'Sales' },
  { to: '/payments', title: 'Payments', icon: IndianRupee, page: Payments, needs: ['payment.view'], group: 'Sales' },
  { to: '/reminders', title: 'Reminders', icon: Bell, page: Reminders, needs: ['payment.view'], group: 'Sales' },
  { to: '/purchase-orders', title: 'Purchase orders', icon: ShoppingCart, page: PurchaseOrders, needs: ['purchase.view', 'grn.create'], group: 'Purchasing' },
  { to: '/grns', title: 'Goods received', icon: PackageCheck, page: Grns, needs: ['purchase.view', 'grn.create'], group: 'Purchasing' },
  { to: '/purchase-invoices', title: 'Supplier invoices', icon: ClipboardList, page: PurchaseInvoices, needs: ['purchase.view'], group: 'Purchasing' },
  { to: '/purchase-returns', title: 'Purchase returns', icon: Undo2, page: PurchaseReturns, needs: ['purchase.view'], group: 'Purchasing' },
  { to: '/inventory', title: 'Inventory', icon: Boxes, page: Inventory, needs: ['inventory.view'], group: 'Stock' },
  { to: '/transfers', title: 'Stock transfers', icon: ArrowLeftRight, page: Transfers, needs: ['transfer.view'], group: 'Stock' },
  { to: '/products', title: 'Products', icon: Package, page: Products, needs: ['masters.view'], group: 'Masters' },
  { to: '/suppliers', title: 'Suppliers', icon: Building2, page: Suppliers, needs: ['purchase.view', 'supplier.manage'], group: 'Masters' },
  { to: '/retailers', title: 'Retailers', icon: Store, page: Retailers, needs: ['sales.view', 'retailer.manage'], group: 'Masters' },
  { to: '/warehouses', title: 'Warehouses', icon: Building2, page: Warehouses, needs: ['masters.view'], group: 'Masters' },
  { to: '/vehicles', title: 'Vehicles', icon: Truck, page: Vehicles, needs: ['masters.view', 'delivery.view'], group: 'Masters' },
  { to: '/accounts', title: 'Chart of accounts', icon: BookOpen, page: Accounts, needs: ['accounting.view'], group: 'Accounting', companyWide: true },
  { to: '/journals', title: 'Journal entries', icon: BookOpen, page: Journals, needs: ['accounting.view'], group: 'Accounting', companyWide: true },
  { to: '/expenses', title: 'Expenses', icon: IndianRupee, page: Expenses, needs: ['expense.manage', 'accounting.view'], group: 'Accounting' },
  { to: '/reports', title: 'Reports', icon: BarChart3, page: Reports, needs: ['reports.view', 'accounting.view'], group: 'Insights' },
  { to: '/users', title: 'Users', icon: Users, page: UsersPage, needs: ['users.manage'], group: 'Administration' },
  { to: '/roles', title: 'Role permissions', icon: ShieldCheck, page: Roles, needs: ['users.manage'], group: 'Administration' },
  { to: '/settings', title: 'Settings', icon: Settings, page: SettingsPage, needs: ['settings.manage'], group: 'Administration' },
  { to: '/audit', title: 'Audit log', icon: ClipboardList, page: AuditLog, needs: ['audit.view'], group: 'Administration' },
];
// Record pages reached from a list.
const DETAILS: { path: string; page: ComponentType; needs: string[] }[] = [
  { path: '/sales/:id', page: InvoiceDetail, needs: ['sales.view'] },
  { path: '/purchase-orders/new', page: NewPurchaseOrder, needs: ['purchase.manage'] },
  { path: '/purchase-orders/:id', page: PurchaseOrderDetail, needs: ['purchase.view', 'grn.create'] },
  { path: '/purchase-invoices/:id', page: PurchaseInvoiceDetail, needs: ['purchase.view'] },
  { path: '/transfers/new', page: NewTransfer, needs: ['transfer.create'] },
  { path: '/transfers/:id', page: TransferDetail, needs: ['transfer.view'] },
  { path: '/retailers/:id', page: RetailerDetail, needs: ['masters.view'] },
];

function Login({ onLogin }: { onLogin: (u: User) => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <div className="scene-night relative min-h-screen overflow-hidden">
      <Suspense fallback={null}><WarehouseScene sites={LOGIN_SITES} distance={18} shift={0.17} className="!absolute inset-0" /></Suspense>
      <div className="pointer-events-none absolute top-6 left-6 z-10 flex items-center gap-3 text-white">
        <span className="brand-mark h-11 w-11 text-lg">SE</span>
        <div><div className="text-xl font-semibold">{BRAND}</div><div className="text-xs text-indigo-200">{TAGLINE} · {LOCATIONS.join(' · ')}</div></div>
      </div>
      <div className="pointer-events-none relative z-10 flex min-h-screen items-end justify-center p-4 pb-8 lg:items-center lg:justify-end lg:pr-16">
        <form className="login-card glass pointer-events-auto w-full max-w-sm rounded-2xl p-7 text-white" onSubmit={async (e) => {
          e.preventDefault(); setBusy(true); setError('');
          try { onLogin((await api('/auth/login', { body: { email, password } })).user); }
          catch (x: any) { setError(x.message); }
          finally { setBusy(false); }
        }}>
          <h1 className="text-lg font-semibold">Welcome back</h1>
          <p className="mb-5 text-indigo-200">Sign in to continue</p>
          <label className="mb-1 block text-xs font-medium text-indigo-100" htmlFor="email">Email</label>
          <input id="email" className="input mb-3 text-slate-800" type="email" required autoFocus autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} />
          <label className="mb-1 block text-xs font-medium text-indigo-100" htmlFor="password">Password</label>
          <input id="password" className="input mb-4 text-slate-800" type="password" required autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          {error && <p className="mb-3 text-red-300" role="alert">{error}</p>}
          <button className="btn w-full border-amber-400 bg-amber-400 font-semibold text-slate-900 hover:bg-amber-300" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
        </form>
      </div>
    </div>
  );
}

function Layout() {
  const { user, can, signOut } = useSession();
  const [open, setOpen] = useState(false);
  const [changing, setChanging] = useState(false);
  const location = useLocation();
  const navigate = useNavigate();
  useEffect(() => setOpen(false), [location.pathname]);
  const items = NAV.filter((n) => can(...n.needs) && (!n.companyWide || user.allWarehouses));
  const groups = [...new Set(items.map((i) => i.group))];
  const hasDashboard = can('dashboard.view');
  // Roles without a dashboard start on their first screen.
  useEffect(() => { if (location.pathname === '/' && !hasDashboard && items[0]) navigate(items[0].to, { replace: true }); }, [location.pathname]);
  return (
    <div className="app-bg flex min-h-screen">
      <aside className={`fixed inset-y-0 left-0 z-40 w-56 overflow-y-auto bg-gradient-to-b from-[#0b0f2a] to-[#1b2258] text-slate-300 lg:static lg:block ${open ? 'block' : 'hidden'}`}>
        <div className="flex items-center gap-2.5 px-4 py-4"><span className="brand-mark h-9 w-9 shrink-0 text-sm">SE</span><div className="text-sm leading-tight font-semibold text-white">{BRAND}</div></div>
        <nav className="pb-6">
          {groups.map((g) => (
            <div key={g} className="mb-2">
              {g && <div className="px-4 py-1 text-[11px] font-semibold tracking-wide text-slate-500 uppercase">{g}</div>}
              {items.filter((i) => i.group === g).map((i) => (
                <NavLink key={i.to} to={i.to} end className={({ isActive }) => `flex items-center gap-2.5 px-4 py-1.5 transition-all hover:bg-white/10 hover:pl-5 hover:text-white ${isActive ? 'border-l-4 border-amber-400 bg-white/15 font-medium text-white' : 'border-l-4 border-transparent'}`}>
                  <i.icon size={15} />{i.title}
                </NavLink>
              ))}
            </div>
          ))}
        </nav>
      </aside>
      {open && <div className="fixed inset-0 z-30 bg-black/30 lg:hidden" onClick={() => setOpen(false)} />}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center gap-3 border-b border-slate-200 bg-white px-4 py-2">
          <button className="btn btn-sm lg:hidden" onClick={() => setOpen(true)} aria-label="Open menu"><Menu size={16} /></button>
          <div className="ml-auto text-right leading-tight"><div className="font-medium">{user.name}</div><div className="text-xs text-slate-500">{label(user.role)}</div></div>
          <button className="btn btn-sm" onClick={() => setChanging(true)}><KeyRound size={14} />Password</button>
          <button className="btn btn-sm" onClick={signOut}><LogOut size={14} />Sign out</button>
        </header>
        <main className="min-w-0 flex-1 p-4 lg:p-6">
          <div key={location.pathname} className="page-enter">
          <Routes>
            {items.map((i) => <Route key={i.to} path={i.to} element={<i.page />} />)}
            {DETAILS.filter((d) => can(...d.needs)).map((d) => <Route key={d.path} path={d.path} element={<d.page />} />)}
            <Route path="*" element={<div className="card p-8 text-center text-slate-500">This page does not exist, or you do not have access to it.</div>} />
          </Routes>
          </div>
        </main>
      </div>
      {changing && (
        <FormModal title="Change password" size="sm" onClose={() => setChanging(false)} success="Password changed"
          fields={[{ name: 'current', label: 'Current password', type: 'password', required: true, wide: true }, { name: 'next', label: 'New password', type: 'password', required: true, wide: true, hint: 'At least 8 characters with letters and numbers' }]}
          onSubmit={(v) => api('/auth/password', { body: v })} />
      )}
    </div>
  );
}

export default function App() {
  const [user, setUser] = useState<User | null | undefined>(undefined);
  const navigate = useNavigate();
  useEffect(() => {
    api('/auth/me').then(setUser).catch(() => setUser(null));
    const out = () => setUser(null);
    window.addEventListener('erp:signed-out', out);
    return () => window.removeEventListener('erp:signed-out', out);
  }, []);
  if (user === undefined) return <Spinner />;
  if (!user) return <Login onLogin={(u) => { setUser(u); navigate('/'); }} />;
  return <SessionProvider user={user} signOut={async () => { await api('/auth/logout', { method: 'POST' }); setUser(null); }}><Layout /></SessionProvider>;
}
