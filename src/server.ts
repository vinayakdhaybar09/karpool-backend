import { createServer } from 'node:http';
import { createApp } from './app.ts';
import { ConfigError, loadConfig, readEnvFile } from './config.ts';
import { createDatabase } from './db/client.ts';
import { createLogger } from './http/logging.ts';
import { attachSocket } from './modules/chat/socket.ts';
import { startWorker } from './worker.ts';

async function start() {
  readEnvFile();
  const config = loadConfig();
  const logger = createLogger(config.LOG_LEVEL);
  const database = createDatabase(config.DATABASE_URL, (error) => {
    logger.warn({ errorName: error.name }, 'A database connection dropped');
  });
  const app = createApp({ config, logger, db: database.orm, pingDatabase: database.ping });
  const server = createServer(app);
  const socket = attachSocket(server, app.locals.realtime);
  const worker = config.JOBS_IN_SERVER
    ? await startWorker({
        jobs: app.locals.jobs,
        connectionString: config.DATABASE_DIRECT_URL ?? config.DATABASE_URL,
        logger,
      }).catch((error: unknown) => {
        // The API stays up without the jobs. They run again after the next start.
        logger.error({ errorName: (error as Error).name }, 'Background jobs did not start');
        return undefined;
      })
    : undefined;

  server.on('error', (error: NodeJS.ErrnoException) => {
    logger.fatal({ errorCode: error.code }, `Could not listen on port ${config.PORT}`);
    process.exit(1);
  });
  server.listen(config.PORT, () => logger.info(`Listening on port ${config.PORT}`));

  let stopping = false;
  const stop = (signal: string) => {
    if (stopping) return;
    stopping = true;
    logger.info(`${signal}: shutting down`);
    setTimeout(() => process.exit(1), 10_000).unref();
    // Open sockets would keep the server from closing.
    void socket.close();
    server.close(() => {
      (worker?.stop() ?? Promise.resolve())
        .catch(() => {})
        .then(() => database.close())
        .finally(() => process.exit(0));
    });
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

start().catch((error: unknown) => {
  // A settings mistake needs its message, not a stack trace.
  console.error(error instanceof ConfigError ? error.message : error);
  process.exit(1);
});
