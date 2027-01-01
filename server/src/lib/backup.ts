import { execFile } from 'node:child_process';
import { mkdir, readdir, stat, unlink } from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config.js';
import { getSettings } from './common.js';
import { bad } from './errors.js';

export async function listBackups() {
  const names = await readdir(config.backupDir).catch(() => []);
  const files = await Promise.all(names.filter((n) => n.endsWith('.dump')).map(async (name) => {
    const s = await stat(path.join(config.backupDir, name));
    return { name, size: s.size, createdAt: s.mtime };
  }));
  return files.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
}

export async function runBackup() {
  await mkdir(config.backupDir, { recursive: true });
  const url = new URL(process.env.DATABASE_URL!);
  const name = `erp-${new Date().toISOString().replace(/[:.]/g, '-')}.dump`;
  // The password goes through the environment so it never appears in the process list.
  const env = { ...process.env, PGPASSWORD: decodeURIComponent(url.password) };
  const args = ['-h', url.hostname, '-p', url.port || '5432', '-U', decodeURIComponent(url.username), '-F', 'c', '-f', path.join(config.backupDir, name), url.pathname.slice(1)];
  await new Promise<void>((resolve, reject) => execFile(config.pgDump, args, { env }, (err, _o, stderr) => {
    if (!err) return resolve();
    reject(bad((err as any).code === 'ENOENT' ? 'pg_dump was not found. Install the PostgreSQL client tools and set PG_DUMP_PATH.' : `Backup failed: ${stderr.trim()}`));
  }));
  const { retentionDays } = (await getSettings()).backup;
  for (const f of await listBackups())
    if (Date.now() - f.createdAt.getTime() > retentionDays * 86400000) await unlink(path.join(config.backupDir, f.name));
  return name;
}

/** Runs the daily backup configured under Settings. */
export function startBackupScheduler() {
  let lastRun = '';
  setInterval(async () => {
    try {
      const { enabled, time } = (await getSettings()).backup;
      const now = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', dateStyle: 'short', timeStyle: 'short', hourCycle: 'h23' }).format(new Date());
      const [day, clock] = now.split(', ');
      if (enabled && clock === time && lastRun !== day) { lastRun = day; await runBackup(); }
    } catch (e) { console.error('Scheduled backup failed:', e); }
  }, 30000).unref();
}
