# FMCG Wholesale ERP: Architecture

## 1. System architecture

```mermaid
flowchart LR
  B[Browser: React + Vite + Tailwind] -->|HTTPS, httpOnly JWT cookie| N[Nginx]
  N -->|static files| W[web/dist]
  N -->|/api| A[Express API, PM2]
  A --> MW[helmet, rate limit, auth, RBAC, warehouse scope, zod, audit]
  MW --> R[Routes]
  R --> S[Domain services: inventory, accounting, purchases, sales, transfers, payments]
  S -->|Prisma, serializable transactions| P[(PostgreSQL)]
  R --> X[PDF and Excel renderers]
```

Rules that hold everywhere:

1. **Stock changes only in `services/inventory.ts`.** Every change writes a `StockMovement` row in the same transaction.
2. **Money posts only through `services/accounting.ts`.** An entry that does not balance is rejected by the service and again by a database trigger.
3. **A business document, its stock movements and its journal entry commit together or not at all.** Transactions are `SERIALIZABLE` and retried on conflict.
4. **Quantities are stored in the product's base unit.** Documents also keep the unit and conversion factor the user entered.
5. **Warehouse scope is enforced on the server** for every warehouse-bound read and write.

## 2. Database ER diagram

```mermaid
erDiagram
  User ||--o{ UserWarehouse : has
  Warehouse ||--o{ UserWarehouse : grants
  User ||--o{ AuditLog : writes

  Category ||--o{ Product : groups
  Brand ||--o{ Product : brands
  Product ||--o{ ProductUnit : converts
  Product ||--o{ RetailerPrice : priced
  Retailer ||--o{ RetailerPrice : has

  Warehouse ||--o{ StockBatch : holds
  Product ||--o{ StockBatch : layered
  StockBatch ||--o{ StockMovement : changes

  Supplier ||--o{ PurchaseOrder : receives
  PurchaseOrder ||--|{ PurchaseOrderLine : contains
  PurchaseOrder ||--o{ Grn : fulfilled_by
  Grn ||--|{ GrnLine : contains
  Grn ||--o| PurchaseInvoice : billed_by
  PurchaseInvoice ||--o{ PurchaseReturn : returned_by
  PurchaseReturn ||--|{ PurchaseReturnLine : contains

  Warehouse ||--o{ StockTransfer : from_to
  StockTransfer ||--|{ StockTransferLine : contains
  StockTransferLine ||--o{ TransferAllocation : picks

  Retailer ||--o{ SalesInvoice : billed
  SalesInvoice ||--|{ SalesLine : contains
  SalesLine ||--o{ SalesLineBatch : consumed
  SalesInvoice ||--o{ CreditNote : credited_by
  CreditNote ||--|{ CreditNoteLine : contains
  SalesInvoice ||--o{ Delivery : shipped_by
  Delivery ||--|{ DeliveryLine : contains

  Payment ||--o{ PaymentAllocation : splits
  SalesInvoice ||--o{ PaymentAllocation : settled_by
  PurchaseInvoice ||--o{ PaymentAllocation : settled_by

  Account ||--o{ JournalLine : posted
  JournalEntry ||--|{ JournalLine : contains
  Account ||--o{ Expense : classifies
```

The full column list is in [server/prisma/schema.prisma](../server/prisma/schema.prisma).

## 3. Module structure

```
server/
  prisma/            schema and migrations
  src/
    lib/             auth, permissions, GST, money, numbering, transactions
    services/        inventory, accounting, purchases, sales, transfers, payments
    routes/          HTTP layer, one file per module
    reports/         report definitions, PDF, Excel
  tests/             unit and end-to-end workflow tests
web/src/
  components/        DataTable, Modal, forms, line editor, toasts
  pages/             one file per module
deploy/              nginx, PM2, backup and restore scripts
docs/                architecture, API, setup, deployment
```

## 4. API structure

All paths are under `/api`. [API.md](API.md) lists each endpoint.

| Prefix | Module |
|---|---|
| `/auth` | login, logout, current user, password |
| `/dashboard` | KPIs and charts |
| `/products`, `/suppliers`, `/retailers`, `/warehouses` | masters |
| `/purchase-orders`, `/grns`, `/purchase-invoices`, `/purchase-returns` | purchasing |
| `/inventory` | stock, batches, movements, adjustments |
| `/transfers` | warehouse transfers |
| `/sales`, `/credit-notes`, `/deliveries` | billing and delivery |
| `/payments`, `/reminders` | receipts, payments, reminders |
| `/accounting` | accounts, journals, expenses |
| `/reports` | screen, Excel and PDF reports |
| `/admin` | users, roles, settings, audit, backup |

## 5. Development roadmap

| Phase | Scope | Exit check |
|---|---|---|
| 1 | Setup, database, authentication, dashboard | login and dashboard tests |
| 2 | Product, supplier, retailer, warehouse masters | CRUD and validation tests |
| 3 | Purchase orders, GRN, supplier invoice, returns, inventory | stock and ledger tests |
| 4 | Warehouse transfers | in-transit and balance tests |
| 5 | Sales, GST billing, delivery | GST unit tests, invoice tests |
| 6 | Credit, payments, sales returns | partial payment and ageing tests |
| 7 | Accounting statements | trial balance and balance sheet tie-out |
| 8 | Reports and analytics | every report renders in JSON, Excel and PDF |
| 9 | Security tests, deployment files, documentation | full workflow suite |

## 6. Business rules chosen where the requirement left room

These are defaults. Change them if your business works differently.

| Topic | Rule |
|---|---|
| When stock leaves | At invoicing. Deliveries track the goods already billed. |
| Valuation | Each receipt is a cost layer. Issues take the oldest layer (FIFO); expiry-tracked products take the earliest expiry (FEFO). Expired stock cannot be sold. |
| Goods received, not billed | Held in a clearing account until the supplier invoice is recorded. |
| Purchase returns | Made against a recorded supplier invoice. |
| Advances | Held in separate advance accounts until allocated to an invoice. |
| Credit limit | A credit sale over the limit is refused unless the user holds `sales.override_credit`. |
| Invoice numbers | `PREFIX/26-27/00001`, one series per document type per April to March year, at most 16 characters. |
| Place of supply | The retailer's state against the selling warehouse's state decides CGST+SGST or IGST. |
| e-invoice and e-way bill | The system builds the JSON payloads and stores IRN and e-way bill numbers. It does not call the government portals. |
