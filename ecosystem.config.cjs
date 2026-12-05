// pm2: `pm2 start ecosystem.config.cjs`. Exactly one process: the email queue, rate limits and settings cache live in memory.
// Staging on the same server: `PM2_NAME=one-desk-staging pm2 start ecosystem.config.cjs` from the staging folder.
module.exports = {
  apps: [
    {
      name: process.env.PM2_NAME || 'one-desk',
      script: 'server.js',
      cwd: __dirname,
      node_args: '--no-warnings --env-file-if-exists=.env',
      exec_mode: 'fork',
      instances: 1,
      max_memory_restart: '400M', // t3.micro has 1 GB shared with Postgres and nginx
      kill_timeout: 10000, // the server needs up to 8 s to finish requests and close the pool on SIGTERM
      exp_backoff_restart_delay: 200, // a failed start (the database not up yet after a reboot) is retried with growing pauses, never given up on
      time: true,
    },
    // ONE Desk 2 (TypeScript, server/): beside the live desk on port 4310, at /v2/. Started once it is built (deploy/V2.md).
    ...(require('node:fs').existsSync(__dirname + '/server/dist/index.js')
      ? [
          {
            name: (process.env.PM2_NAME || 'one-desk') + '-v2',
            script: 'dist/index.js',
            cwd: __dirname + '/server',
            node_args: '--env-file-if-exists=.env',
            exec_mode: 'fork',
            instances: 1,
            max_memory_restart: '300M',
            kill_timeout: 10000,
            exp_backoff_restart_delay: 200,
            time: true,
          },
        ]
      : []),
  ],
};
