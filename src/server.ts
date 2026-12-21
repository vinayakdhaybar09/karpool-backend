import { createServer } from 'node:http';
import { createApp } from './app.ts';
import { ConfigError, loadConfig, readEnvFile } from './config.ts';
import { createDatabase } from './db/client.ts';
import { createLogger } from './http/logging.ts';

function start() {
  readEnvFile();
  const config = loadConfig();
  const logger = createLogger(config.LOG_LEVEL);
  const database = createDatabase(config.DATABASE_URL, (error) => {
    logger.warn({ errorName: error.name }, 'A database connection dropped');
  });
  const server = createServer(
    createApp({ config, logger, db: database.orm, pingDatabase: database.ping }),
  );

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
    server.close(() => {
      database.close().finally(() => process.exit(0));
    });
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

try {
  start();
} catch (error) {
  // A settings mistake needs its message, not a stack trace.
  console.error(error instanceof ConfigError ? error.message : error);
  process.exit(1);
}
