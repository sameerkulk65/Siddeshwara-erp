// pm2 start deploy/ecosystem.config.cjs
const path = require('path');
module.exports = {
  apps: [{
    name: 'erp-api',
    cwd: path.join(__dirname, '..', 'server'),
    script: 'dist/index.js',
    // One instance: the backup scheduler and rate limiter keep state in memory.
    instances: 1,
    exec_mode: 'fork',
    env: { NODE_ENV: 'production' },
    max_memory_restart: '700M',
    time: true,
  }],
};
