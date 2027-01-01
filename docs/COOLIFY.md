# Deploying on Coolify

`docker-compose.yaml` runs two containers: the app (API and web front end, port 4000) and PostgreSQL 17.

## 1. Point your domain at the server
Add a DNS `A` record, for example `erp.yourdomain.com`, with your Coolify server's IP address. The app must be opened over **HTTPS**: the sign-in cookie is not sent over plain HTTP.

## 2. Create the resource
1. In Coolify, open a project and choose **+ New** → **Public Repository** (or your GitHub App for a private one).
2. Repository: `https://github.com/Neuronixtech/Siddeshwara-erp`, branch `main`.
3. Build pack: **Docker Compose**. Compose location: `/docker-compose.yaml`.

## 3. Set the environment variables

| Variable | Value |
|---|---|
| `APP_URL` | `https://erp.yourdomain.com` (no trailing slash, no port) |
| `POSTGRES_PASSWORD` | long random value, letters and digits only: `openssl rand -hex 24` |
| `JWT_SECRET` | `openssl rand -hex 48` |
| `ADMIN_EMAIL` | the email you will sign in with |
| `ADMIN_PASSWORD` | a strong password, 8 characters or more |

`ADMIN_EMAIL` and `ADMIN_PASSWORD` are used only when the first admin is created. Change the password inside the app afterwards.
Do not change `POSTGRES_PASSWORD` after the first deployment: the database keeps the original one.

## 4. Set the domain and deploy
For the **app** service, set the domain to `https://erp.yourdomain.com:4000`. The `:4000` tells Coolify which container port to use; visitors do not type it. Give the `db` service no domain. Then press **Deploy**.

Each start applies new database migrations and creates the first admin if none exists. Check `https://erp.yourdomain.com/api/health`: it should return `{"status":"ok"}`.

## 5. First use
The database starts **empty**. Enter company details under Settings, then add warehouses, products, suppliers, retailers and vehicles. Sample data cannot be loaded in production.

## Updates
Push to `main`, then press **Redeploy** (or turn on automatic deployment in Coolify). Data is kept in the `pgdata`, `uploads` and `backups` volumes. Deleting the resource together with its volumes deletes the data.

## Backups
Turn on the daily backup under Settings, or take one there at any time and download it. The `backups` volume is on the same server as the database, so also keep copies elsewhere.

Restore, from the server, with the app stopped:
```
docker exec -i <db-container> pg_restore -U erp -d erp --clean --if-exists < erp-backup.dump
```
Uploaded supplier bills are in the `uploads` volume and are not part of the database dump.
