import { PgBoss } from 'pg-boss';
import type { Logger } from 'pino';
import { createApp } from './app.ts';
import { loadConfig, readEnvFile } from './config.ts';
import { createDatabase } from './db/client.ts';
import { createLogger } from './http/logging.ts';
import { JOB_NAMES, SCHEDULE, type Jobs } from './jobs/index.ts';

/** pg-boss keeps its tables in a schema of its own, made when it first starts. */
export const QUEUE_SCHEMA = 'pgboss';

export interface WorkerOptions {
  jobs: Jobs;
  /** Not through a pooler: pg-boss needs a steady connection. */
  connectionString: string;
  logger: Logger;
  /** How often an idle worker looks for a job. Each look is a query, so keep it long on Neon. */
  pollSeconds?: number;
}

/**
 * Runs the jobs on their schedule. Safe to start in several places at once: pg-boss gives each
 * scheduled run to one of them, and the jobs themselves are safe to run twice.
 */
export async function startWorker(options: WorkerOptions) {
  const { jobs, connectionString, logger, pollSeconds = 10 } = options;
  const boss = new PgBoss({
    connectionString,
    schema: QUEUE_SCHEMA,
    application_name: 'karpool-jobs',
    max: 3,
  });
  boss.on('error', (error) =>
    logger.error({ errorName: error.name }, 'The job queue had a problem'),
  );
  await boss.start();

  for (const name of JOB_NAMES) {
    // One waiting or running copy at a time, so a slow run never piles up behind itself.
    await boss.createQueue(name, {
      policy: 'exclusive',
      retryLimit: 2,
      retryDelay: 30,
      retryBackoff: true,
      expireInSeconds: 600,
    });
    await boss.schedule(name, SCHEDULE[name], null, { tz: 'UTC' });
    await boss.work(name, { pollingIntervalSeconds: pollSeconds }, async () => {
      const result = await jobs[name]();
      // Only counts: names, phone numbers and places never go in a log.
      logger.info({ job: name, ...result }, 'Job finished');
    });
  }
  logger.info({ jobs: JOB_NAMES.length }, 'Background jobs are running');

  return {
    /** For tests, which look at the schedules. */
    boss,
    async stop() {
      await boss.stop({ graceful: true, timeout: 10_000 });
    },
  };
}

/** `npm run worker`: the jobs alone, without the API. */
async function main() {
  readEnvFile();
  const config = loadConfig();
  const logger = createLogger(config.LOG_LEVEL);
  const database = createDatabase(config.DATABASE_URL);
  const app = createApp({ config, logger, db: database.orm, pingDatabase: database.ping });
  const worker = await startWorker({
    jobs: app.locals.jobs,
    connectionString: config.DATABASE_DIRECT_URL ?? config.DATABASE_URL,
    logger,
  });
  let stopping = false;
  const stop = (signal: string) => {
    if (stopping) return;
    stopping = true;
    logger.info(`${signal}: stopping the jobs`);
    setTimeout(() => process.exit(1), 15_000).unref();
    worker
      .stop()
      .then(() => database.close())
      .finally(() => process.exit(0));
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
