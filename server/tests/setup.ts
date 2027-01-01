// A throwaway PostgreSQL cluster for each test run, driven by pg_ctl so that it always shuts down cleanly.
import { execFileSync, execSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

export default async function setup() {
  const platform = process.platform === 'win32' ? 'windows' : process.platform;
  const bin = await import(`@embedded-postgres/${platform}-${process.arch}`);
  const port = process.env.TEST_DB_PORT!;
  const dir = mkdtempSync(path.join(tmpdir(), 'erp-test-'));
  const data = path.join(dir, 'data'), pwfile = path.join(dir, 'pw');
  writeFileSync(pwfile, 'erp\n');
  execFileSync(bin.initdb, ['-D', data, '-U', 'erp', `--pwfile=${pwfile}`, '--auth=password', '--encoding=UTF8', '--locale=C'], { stdio: 'ignore' });
  execFileSync(bin.pg_ctl, ['-D', data, '-l', path.join(dir, 'log'), '-o', `-p ${port} -c listen_addresses=127.0.0.1`, '-w', 'start'], { stdio: 'ignore' });
  // The built-in "postgres" database is enough for a disposable cluster.
  process.env.DATABASE_URL = `postgresql://erp:erp@127.0.0.1:${port}/postgres`;
  const stop = () => {
    execFileSync(bin.pg_ctl, ['-D', data, '-m', 'fast', '-w', 'stop'], { stdio: 'ignore' });
    rmSync(dir, { recursive: true, force: true });
  };
  try {
    execSync('npx prisma migrate deploy', { env: process.env, stdio: 'pipe' });
  } catch (e) {
    stop();
    throw e;
  }
  return stop;
}
