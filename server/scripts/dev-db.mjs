// Project-local PostgreSQL for development. Production uses a normal PostgreSQL server.
import EmbeddedPostgres from 'embedded-postgres';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const dir = fileURLToPath(new URL('../.pgdata', import.meta.url));
const pg = new EmbeddedPostgres({
  databaseDir: dir, user: 'erp', password: 'erp', port: Number(process.env.DEV_DB_PORT ?? 5433), persistent: true,
  initdbFlags: ['--encoding=UTF8', '--locale=C'], onLog: () => {}, onError: (e) => console.error(String(e)),
});
const fresh = !existsSync(`${dir}/PG_VERSION`);
if (fresh) await pg.initialise();
await pg.start();
if (fresh) await pg.createDatabase('erp');
console.log('PostgreSQL ready on port', process.env.DEV_DB_PORT ?? 5433, '(Ctrl+C to stop)');
const stop = async () => { await pg.stop(); process.exit(0); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
