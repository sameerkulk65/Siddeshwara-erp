// Starts Vitest from the canonical path (Windows terminals may report a lower-case drive letter, which loads
// modules twice) and gives the throwaway database a free port.
import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import path from 'node:path';

const cwd = realpathSync.native(process.cwd());
const port = await new Promise((resolve) => { const s = createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
const vitest = path.join(path.dirname(createRequire(path.join(cwd, 'package.json')).resolve('vitest/package.json')), 'vitest.mjs');
const r = spawnSync(process.execPath, [vitest, 'run', ...process.argv.slice(2)], { cwd, stdio: 'inherit', env: { ...process.env, TEST_DB_PORT: String(port) } });
process.exit(r.status ?? 1);
