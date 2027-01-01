# API reference

Base path `/api`. JSON in and out. Dates are `YYYY-MM-DD`.

**Auth:** `POST /auth/login` sets an httpOnly cookie and also returns `token` for `Authorization: Bearer` clients.
**Errors:** `{ "error": "message" }` with 400, 401, 403, 404 or 409.
**Lists** accept `page`, `pageSize` (max 500), `q`, and where relevant `warehouseId`, `from`, `to`, `status`; they return `{ rows, total, page, pageSize }`.

The permission column names what the role needs. Warehouse-bound records are also limited to the user's warehouses.

## Auth and administration

| Method and path | Permission | Purpose |
|---|---|---|
| POST `/auth/login`, `/auth/logout` | none | `{email, password}` |
| GET `/auth/me`; POST `/auth/password` | signed in | `{current, next}` |
| GET/POST `/admin/users`; PUT `/admin/users/:id` | users.manage | |
| GET `/admin/roles`; PUT `/admin/roles/:role` | users.manage | `{permissions[]}` |
| GET `/admin/settings` / PUT | signed in / settings.manage | sections `company, invoice, gst, backup, inventory` |
| GET `/admin/audit` | audit.view | |
| GET/POST `/admin/backups`; GET `/admin/backups/:name` | settings.manage | list, create, download |
| GET `/health` | none | database check |
| GET `/dashboard?warehouseId=` | dashboard.view | sections depend on permissions |

## Masters

| Method and path | Permission |
|---|---|
| GET `/products`, `/products/lookup?q=&warehouseId=&retailerId=`, `/products/meta` | masters.view |
| POST `/products`, PUT `/products/:id` | product.manage |
| GET `/suppliers`; POST, PUT `/:id` | masters.view; supplier.manage |
| GET `/retailers`, `/retailers/:id`; POST, PUT `/:id` | masters.view; retailer.manage |
| PUT, DELETE `/retailers/:id/prices/:productId` | retailer.manage |
| GET `/warehouses`; POST, PUT `/:id` | signed in; warehouse.manage |

## Purchasing

| Method and path | Permission | Body |
|---|---|---|
| GET `/purchase-orders`, `/:id` | purchase.view or grn.create | |
| POST `/purchase-orders` | purchase.manage | `{supplierId, warehouseId, date?, lines:[{productId, unit, qty, rate}]}` |
| POST `/purchase-orders/:id/approve`, `/cancel` | purchase.manage | |
| GET `/grns`, `/:id`; POST `/grns` | grn.create | `{poId, lines:[{poLineId, receivedQty, rejectedQty, rejectReason?, batchNo?, expiryDate?}]}` |
| GET `/purchase-invoices`, `/:id` | purchase.view | |
| POST `/purchase-invoices` | purchaseinvoice.create | `{grnId, supplierInvoiceNo, date?, dueDate?, taxable?, tax?}` |
| POST `/purchase-invoices/:id/attachment` | purchaseinvoice.create | multipart `file` (PDF, PNG, JPEG, 5 MB) |
| GET `/attachments/:id` | purchase.view | |
| GET `/purchase-returns`; POST | purchase.view; purchasereturn.create | `{invoiceId, reason, lines:[{grnLineId, qty}]}` |

## Inventory and transfers

| Method and path | Permission | Body |
|---|---|---|
| GET `/inventory/stock`, `/batches`, `/movements` | inventory.view | |
| POST `/inventory/adjustments` | inventory.adjust | `{type: OPENING/IN/OUT/DAMAGE/WRITE_OFF, warehouseId, productId, unit, qty, reason, unitCost?, batchId?, batchNo?, expiryDate?}` |
| GET `/transfers`, `/:id` | transfer.view | |
| POST `/transfers` | transfer.create | `{fromId, toId, lines:[{productId, unit, qty}]}` |
| POST `/transfers/:id/approve`, `/reject`, `/dispatch` | transfer.approve | dispatch: `{vehicleNo?}` |
| POST `/transfers/:id/receive` | transfer.receive | `{lines?:[{lineId, qty}]}` |
| POST `/transfers/:id/cancel` | transfer.create | |

## Sales and delivery

| Method and path | Permission | Body |
|---|---|---|
| GET `/sales`, `/sales/:id`, `/:id/pdf`, `/:id/einvoice`, `/:id/ewaybill` | sales.view | |
| POST `/sales/preview`, `/sales` | sales.create | `{retailerId, warehouseId, paymentType, priceInclusive?, lines:[{productId, unit, qty, rate?, discountPct?}], payment?:{method, reference?}, overrideCredit?}` |
| PATCH `/sales/:id/compliance` | sales.create | `{irn, ackNo, ewayBillNo, vehicleNo}` |
| POST `/sales/:id/debit-note` | sales.return | `{reason, amount, gstRate}` |
| GET `/credit-notes`, `/:id/pdf` | sales.view | |
| POST `/credit-notes` | sales.return | `{invoiceId, reason, lines?:[{salesLineId, qty, restock: GOOD/DAMAGED}], amount?, gstRate?}` |
| GET `/deliveries` | delivery.view | executives see their own |
| GET `/deliveries/assignees`, `/deliverable/:invoiceId`; POST `/deliveries` | delivery.manage | `{invoiceId, lines:[{salesLineId, qty}]}` |
| POST `/deliveries/:id/advance` | delivery.manage or delivery.update | `{action: next/cancel/deliver, assigneeId?, vehicleNo?, delivered?}` |

## Payments and accounting

| Method and path | Permission | Body |
|---|---|---|
| GET `/payments`, `/payments/open-invoices?direction=&partyId=` | payment.view | |
| POST `/payments` | payment.receive (IN) or payment.pay (OUT) | `{direction, partyId, method, amount, reference?, allocations?:[{invoiceId, amount}], autoAllocate?}` |
| POST `/payments/:id/allocate`, `/refund` | as above | |
| POST `/payments/:id/reverse` | accounting.manage | `{reason}` |
| GET, POST `/reminders` | payment.view | |
| GET `/accounting/accounts`; POST, PUT `/:id` | accounting.view; accounting.manage | |
| GET, POST `/accounting/journals` | accounting.view; accounting.manage | `{narration, lines:[{accountId, debit, credit}]}` |
| GET, POST `/accounting/expenses` | expense.manage | `{accountId, paidFromId, amount, inputGst?, warehouseId?}` |

## Reports

`GET /reports` lists what the caller may run. `GET /reports/:key?format=json|xlsx|pdf` takes `from, to, warehouseId, productId, retailerId, supplierId`.

| Group | Keys |
|---|---|
| Sales | sales-daily, sales-monthly, sales-yearly, sales-register, product-sales, retailer-sales, delivery-pending |
| Purchases | purchase-register, supplier-purchases |
| Inventory | warehouse-stock, inventory-valuation, stock-movement, expiry, low-stock, product-velocity |
| Outstanding | retailer-outstanding, supplier-outstanding, retailer-ledger, supplier-ledger |
| GST | gst-summary, gst-outward, gst-hsn |
| Finance | expenses, profitability |
| Accounting | trial-balance, profit-loss, balance-sheet, cash-flow, cash-book, bank-book, general-ledger, receivable-ledger, payable-ledger |

## Vehicles
- `GET /api/vehicles` — paginated; filters `q`, `status`, `warehouseId`. Rows include `warehouseName`, `onTrip` (challan or transfer number) and `alerts` for documents expired or due within 30 days.
- `POST /api/vehicles`, `PUT /api/vehicles/:id` — need `delivery.manage` and access to the warehouse. Body: `number`, `type`, `warehouseId`, and optionally `make`, `capacityKg`, `driverName`, `driverPhone`, `insuranceExpiry`, `fitnessExpiry`, `permitExpiry`, `pucExpiry`, `active`.

## Printable bills
`GET /api/{sales|credit-notes|deliveries|transfers|payments|purchase-orders|purchase-invoices|purchase-returns}/:id/pdf` returns a PDF. Add `?download=1` to save it instead of opening it. Each follows the access rules of its screen.
