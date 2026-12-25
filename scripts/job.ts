// Runs one background job by hand, once: npm run job -- <name> [--at 2026-12-26T10:00:00Z]
// `--at` pretends it is that moment, which is how rides are closed "later" while testing.
import { createApp } from '../src/app.ts';
import { loadConfig, readEnvFile } from '../src/config.ts';
import { createDatabase } from '../src/db/client.ts';
import { createLogger } from '../src/http/logging.ts';
import { JOB_NAMES, type JobName } from '../src/jobs/index.ts';

readEnvFile();
const config = loadConfig();
if (config.NODE_ENV === 'production') {
  console.error('Running jobs by hand is for development only.');
  process.exit(1);
}

const [name, flag, value] = process.argv.slice(2);
if (!name || !JOB_NAMES.includes(name as JobName)) {
  console.error(`Choose a job: ${JOB_NAMES.join(', ')}`);
  process.exit(1);
}
let at: Date | undefined;
if (flag === '--at') {
  at = new Date(String(value));
  if (Number.isNaN(at.getTime())) {
    console.error('Use a time such as --at 2026-12-26T10:00:00Z');
    process.exit(1);
  }
}

const database = createDatabase(config.DATABASE_URL);
try {
  const app = createApp({
    config,
    logger: createLogger('silent'),
    db: database.orm,
    pingDatabase: database.ping,
    ...(at && { now: () => at }),
  });
  const result = await app.locals.jobs[name as JobName]();
  console.log(`${name}${at ? ` (as of ${at.toISOString()})` : ''}:`, JSON.stringify(result));
} finally {
  await database.close();
}
