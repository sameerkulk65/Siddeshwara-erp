# Deploying on Linux (Ubuntu 22.04 or 24.04)

Nginx serves the web app and forwards `/api` to the Node process managed by PM2. PostgreSQL runs on the same machine.

## 1. Install

```bash
sudo apt update && sudo apt install -y postgresql nginx git
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs
sudo npm install -g pm2
sudo adduser --system --group --home /var/www/erp erp
```

## 2. Database

```bash
sudo -u postgres createuser --pwprompt erp
sudo -u postgres createdb --owner=erp erp
```

## 3. Application

Copy the project to `/var/www/erp` (without `node_modules`, `.env`, `.pgdata` or `uploads`), then:

```bash
sudo chown -R erp:erp /var/www/erp
sudo -u erp -H bash
cd /var/www/erp
npm ci
cp server/.env.example server/.env && chmod 600 server/.env
nano server/.env
```

Set in `server/.env`:

| Variable | Value |
|---|---|
| `NODE_ENV` | `production` |
| `DATABASE_URL` | `postgresql://erp:PASSWORD@localhost:5432/erp` |
| `JWT_SECRET` | output of `openssl rand -hex 48` |
| `WEB_ORIGIN` | `https://erp.example.com` |
| `COOKIE_SECURE` | `true` |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | first login; change the password after signing in |
| `PG_DUMP_PATH` | `pg_dump` |

```bash
npm run db:migrate
npm run db:seed
npm run build
pm2 start deploy/ecosystem.config.cjs
pm2 save
exit
sudo env PATH=$PATH pm2 startup systemd -u erp --hp /var/www/erp   # start on boot
```

## 4. Nginx and HTTPS

```bash
sudo cp /var/www/erp/deploy/nginx.conf /etc/nginx/sites-available/erp
sudo sed -i 's/erp.example.com/your.domain/' /etc/nginx/sites-available/erp
sudo ln -s /etc/nginx/sites-available/erp /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
sudo apt install -y certbot python3-certbot-nginx
sudo certbot --nginx -d your.domain --redirect
sudo ufw allow 'Nginx Full' && sudo ufw allow OpenSSH && sudo ufw enable
```

Nginx needs read access to `web/dist`.

## 5. Backup

Use **either** the in-app schedule (Settings → Database backup) **or** cron. Cron also archives uploaded bills:

```
0 2 * * * cd /var/www/erp && set -a && . server/.env && set +a && deploy/backup.sh /var/backups/erp
```

Create the folder first: `sudo install -d -o erp -g erp -m 700 /var/backups/erp`.
Copy backups to another machine. A backup on the same disk does not survive that disk.

## 6. Restore

```bash
pm2 stop erp-api
set -a && . server/.env && set +a
deploy/restore.sh /var/backups/erp/erp-YYYY-MM-DD_HHMMSS.dump
tar -xzf /var/backups/erp/uploads-YYYY-MM-DD_HHMMSS.tar.gz -C server
pm2 start erp-api
```

Rehearse a restore into a spare database before you rely on the backups.

## 7. Update

```bash
deploy/backup.sh /var/backups/erp      # with DATABASE_URL loaded
npm ci && npm run db:migrate && npm run build && pm2 restart erp-api
```
