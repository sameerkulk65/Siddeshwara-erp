# Siddeshwara Enterprises: Wholesale Distribution ERP

Multi-warehouse inventory, purchasing, GST billing, delivery, retailer credit, double-entry accounting and reports.

React, TypeScript, Vite and Tailwind on the front; Node.js, Express, Prisma and PostgreSQL behind.

Deploying on Coolify: see [docs/COOLIFY.md](docs/COOLIFY.md).

Run it on Windows

Needs Node.js 20 or newer. A PostgreSQL install is not required for development.

```powershell
npm install
Copy-Item server\.env.example server\.env   # skip if server\.env already exists
# Set JWT_SECRET and ADMIN_PASSWORD in server\.env
```

Terminal 1, the database (keep it open):

```powershell
npm run db:start
```

Terminal 2, first time only, then the API:

```powershell
npm run db:migrate
npm run db:seed
npm run dev:server
```

Terminal 3, the web app:

```powershell
npm run dev:web
```

Open http://localhost:5173 and sign in with `ADMIN_EMAIL` and `ADMIN_PASSWORD` from `server\.env`.

For sample data on an empty database, run `npm run db:demo` while the database is running. Everything it creates is made up. It does nothing if products or warehouses already exist. To start clean again, stop the database, delete `server\.pgdata`, then run `db:start`, `db:migrate` and `db:seed`; this removes **all** data.

To use your own PostgreSQL instead, set `DATABASE_URL` in `server\.env` and skip `db:start`.

## First-time setup in the app

1. **Settings**: company name, address with PIN code, GSTIN, state, invoice prefix.
2. **Warehouses**, **Products** (with pack sizes, such as 1 BAG = 25 KG), **Suppliers**, **Retailers** (with credit limits).
3. **Inventory → Adjust stock → Opening stock** for goods already on your shelves.
4. **Users**: create staff logins and assign their warehouses.

## Daily flow

Purchase order → approve → receive goods (GRN) → record supplier invoice → pay.
New sale → print invoice → delivery challan → receive payment → credit note for returns.

## Tests

```powershell
npm test
```

Starts a disposable PostgreSQL, applies the migrations and runs GST unit tests and end-to-end business scenarios.

## Documentation

- [Architecture and business rules](docs/ARCHITECTURE.md)
- [API](docs/API.md)
- [Deployment, backup and restore](docs/DEPLOYMENT.md)

## Known limits

Check these against your business before going live.

- **One GSTIN per company.** Warehouses in different states would need their own GSTINs and a tax invoice for transfers between them. Neither is implemented.
- **e-invoice and e-way bill** payloads are generated, but nothing is submitted to government portals. Validate the JSON against the current portal schema before use.
- **GST rates and thresholds** are settings. Confirm them with your tax adviser. Compensation cess, reverse charge, TCS/TDS and the composition scheme are not handled.
- **GST reports** are working summaries, not GSTR filing files.
- **Opening balances** for retailers and suppliers have no import screen. Opening stock does.
- **Purchase returns** need the supplier invoice to be recorded first.
- **Fixed assets and year-end closing** are not automated. Retained earnings are computed on the balance sheet.
- Valuation is held per batch, so it can differ from the ledger by a few paise.
