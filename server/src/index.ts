import { createApp } from './app.js';
import { config } from './config.js';
import { db } from './db.js';
import { startBackupScheduler } from './lib/backup.js';

const server = createApp().listen(config.port, () => console.log(`ERP API listening on http://localhost:${config.port}`));
startBackupScheduler();
for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.on(signal, () => server.close(() => db.$disconnect().then(() => process.exit(0))));
