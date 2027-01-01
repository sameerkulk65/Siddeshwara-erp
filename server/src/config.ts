import 'dotenv/config';

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing environment variable ${name}. Copy .env.example to .env.`);
  return v;
}

export const config = {
  env: process.env.NODE_ENV ?? 'development',
  port: Number(process.env.PORT ?? 4000),
  jwtSecret: required('JWT_SECRET'),
  jwtExpiresIn: process.env.JWT_EXPIRES_IN ?? '8h',
  webOrigin: process.env.WEB_ORIGIN ?? 'http://localhost:5173',
  cookieSecure: process.env.COOKIE_SECURE === 'true',
  uploadDir: process.env.UPLOAD_DIR ?? './uploads',
  backupDir: process.env.BACKUP_DIR ?? './backups',
  pgDump: process.env.PG_DUMP_PATH || 'pg_dump',
  /** Built front end to serve from this process. Unset in development and behind Nginx. */
  webDir: process.env.WEB_DIR,
  /** Reverse proxies in front of the app: a hop count, or the default of loopback only. */
  trustProxy: /^\d+$/.test(process.env.TRUST_PROXY ?? '') ? Number(process.env.TRUST_PROXY) : 'loopback',
};
if (config.jwtSecret.length < 32) throw new Error('JWT_SECRET must be at least 32 characters.');
