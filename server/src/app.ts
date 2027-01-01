import { Prisma } from '@prisma/client';
import cookieParser from 'cookie-parser';
import path from 'node:path';
import express, { type ErrorRequestHandler } from 'express';
import { rateLimit } from 'express-rate-limit';
import helmet from 'helmet';
import multer from 'multer';
import { config } from './config.js';
import { db } from './db.js';
import { authenticate } from './lib/auth.js';
import { AppError } from './lib/errors.js';
import { admin } from './routes/admin.js';
import { auth } from './routes/auth.js';
import { dashboard } from './routes/dashboard.js';
import { finance } from './routes/finance.js';
import { inventory } from './routes/inventory.js';
import { masters } from './routes/masters.js';
import { vehicles } from './routes/vehicles.js';
import { bills } from './routes/bills.js';
import { purchases } from './routes/purchases.js';
import { reports } from './routes/reports.js';
import { sales } from './routes/sales.js';

const SECRET = /password|current|next|token|secret/i;
const redact = (body: any): any => (body && typeof body === 'object' ? Object.fromEntries(Object.entries(body).map(([k, v]) => [k, SECRET.test(k) ? '***' : v])) : undefined);

export function createApp() {
  const app = express();
  app.set('trust proxy', config.trustProxy);
  app.disable('x-powered-by');
  app.use(helmet());
  app.use('/api', rateLimit({ windowMs: 60_000, limit: config.env === 'test' ? 100000 : 600, standardHeaders: true, legacyHeaders: false }));
  app.use(express.json({ limit: '1mb' }));
  app.use(cookieParser());

  // Cross-site request forgery: the cookie is SameSite=Strict, and a foreign Origin is refused as well.
  app.use('/api', (req, _res, next) => {
    const origin = req.headers.origin;
    if (req.method !== 'GET' && origin && origin !== config.webOrigin && new URL(origin).host !== req.headers.host) throw new AppError('Request origin not allowed.', 403);
    next();
  });

  app.get('/api/health', async (_req, res) => { await db.$queryRaw`SELECT 1`; res.json({ status: 'ok' }); });
  app.use('/api/auth', auth);
  app.use('/api', authenticate, (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    // Record every successful change.
    if (req.method !== 'GET' && !req.path.endsWith('/preview')) {
      res.on('finish', () => {
        if (res.statusCode >= 400) return;
        const parts = req.originalUrl.split('?')[0].replace(/^\/api\//, '').split('/');
        const entity = parts[0] === 'accounting' || parts[0] === 'inventory' ? `${parts[0]}/${parts[1]}` : parts[0];
        db.auditLog.create({ data: { userId: req.user.id, userName: req.user.name, action: req.method, entity, entityId: parts.slice(entity.split('/').length).join('/') || null, details: redact(req.body), ip: req.ip } })
          .catch((e) => console.error('Audit log failed:', e));
      });
    }
    next();
  });
  app.use('/api/admin', admin);
  app.use('/api', dashboard, masters, vehicles, bills, purchases, inventory, sales, finance, reports);
  app.use('/api', () => { throw new AppError('Endpoint not found.', 404); });

  if (config.webDir) {
    const root = path.resolve(config.webDir);
    // Asset file names carry a content hash, so they can be cached for good.
    app.use('/assets', express.static(path.join(root, 'assets'), { immutable: true, maxAge: '1y' }), (_req, res) => void res.status(404).end());
    app.use(express.static(root));
    // Every other page address is handled by the front end's router.
    app.use((req, res, next) => (req.method === 'GET' && req.accepts('html') ? res.sendFile(path.join(root, 'index.html')) : next()));
  }

  const onError: ErrorRequestHandler = (err, _req, res, _next) => {
    let status = 500, message = 'Something went wrong. Please try again.';
    if (err instanceof AppError) ({ status, message } = err);
    else if (err instanceof multer.MulterError) { status = 400; message = err.code === 'LIMIT_FILE_SIZE' ? 'The file is larger than 5 MB.' : err.message; }
    else if (err instanceof Prisma.PrismaClientKnownRequestError) {
      if (err.code === 'P2002') { status = 409; message = `A record with this ${(err.meta?.target as string[])?.join(', ') ?? 'value'} already exists.`; }
      else if (err.code === 'P2003') { status = 400; message = 'A referenced record does not exist or is still in use.'; }
      else if (err.code === 'P2025') { status = 404; message = 'Record not found.'; }
      else if (err.code === 'P2034') { status = 409; message = 'Another change happened at the same time. Please retry.'; }
    } else if (err?.type === 'entity.parse.failed') { status = 400; message = 'Invalid JSON.'; }
    if (status >= 500) console.error(err);
    if (res.headersSent) return void res.end();
    res.status(status).json({ error: message });
  };
  app.use(onError);
  return app;
}
