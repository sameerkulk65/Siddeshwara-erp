import type { Role } from '@prisma/client';

export const PERMISSIONS = [
  'dashboard.view',
  'masters.view', 'product.manage', 'supplier.manage', 'retailer.manage', 'warehouse.manage',
  'purchase.view', 'purchase.manage', 'grn.create', 'purchaseinvoice.create', 'purchasereturn.create',
  'inventory.view', 'inventory.adjust',
  'transfer.view', 'transfer.create', 'transfer.approve', 'transfer.receive',
  'sales.view', 'sales.create', 'sales.return', 'sales.override_credit',
  'delivery.view', 'delivery.manage', 'delivery.update',
  'payment.view', 'payment.receive', 'payment.pay',
  'accounting.view', 'accounting.manage', 'expense.manage',
  'reports.view',
  'users.manage', 'settings.manage', 'audit.view',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const VIEW: Permission[] = ['dashboard.view', 'masters.view', 'reports.view'];
const STOCK: Permission[] = ['inventory.view', 'transfer.view'];

/** Seeded defaults. Super Admin can change any role except Super Admin from the UI. */
export const DEFAULT_ROLE_PERMISSIONS: Record<Role, Permission[]> = {
  SUPER_ADMIN: [...PERMISSIONS],
  ADMIN: [...PERMISSIONS],
  WAREHOUSE_MANAGER: [...VIEW, ...STOCK, 'inventory.adjust', 'transfer.create', 'transfer.approve', 'transfer.receive', 'purchase.view', 'grn.create', 'sales.view', 'delivery.view', 'delivery.manage', 'delivery.update'],
  PURCHASE_MANAGER: [...VIEW, ...STOCK, 'product.manage', 'supplier.manage', 'purchase.view', 'purchase.manage', 'grn.create', 'purchaseinvoice.create', 'purchasereturn.create', 'payment.view'],
  INVENTORY_MANAGER: [...VIEW, ...STOCK, 'product.manage', 'inventory.adjust', 'transfer.create', 'transfer.approve', 'transfer.receive', 'purchase.view', 'grn.create'],
  SALES_MANAGER: [...VIEW, ...STOCK, 'retailer.manage', 'sales.view', 'sales.create', 'sales.return', 'sales.override_credit', 'delivery.view', 'delivery.manage', 'payment.view', 'payment.receive'],
  SALES_EXECUTIVE: ['dashboard.view', 'masters.view', 'inventory.view', 'retailer.manage', 'sales.view', 'sales.create', 'delivery.view', 'payment.view'],
  BILLING_OPERATOR: ['dashboard.view', 'masters.view', 'inventory.view', 'sales.view', 'sales.create', 'delivery.view', 'payment.view', 'payment.receive'],
  ACCOUNTANT: [...VIEW, 'purchase.view', 'purchaseinvoice.create', 'sales.view', 'payment.view', 'payment.receive', 'payment.pay', 'accounting.view', 'accounting.manage', 'expense.manage', 'audit.view'],
  DELIVERY_EXECUTIVE: ['delivery.view', 'delivery.update'],
};
