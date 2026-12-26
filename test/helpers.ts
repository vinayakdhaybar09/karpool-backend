import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { sql } from 'drizzle-orm';
import { createApp, type AppDependencies } from '../src/app.ts';
import { createDatabase, type Orm } from '../src/db/client.ts';
import { createLogger } from '../src/http/logging.ts';
import { testDatabaseUrl } from './database-url.ts';

export const testConfig: AppDependencies['config'] = {
  NODE_ENV: 'test',
  JWT_SECRET: 'a-test-secret-that-is-long-enough-to-use',
  ACCESS_TOKEN_MINUTES: 15,
  MIN_APP_VERSION: '1.0.0',
  ORS_BASE_URL: 'https://api.heigit.org',
  STORAGE_DIR: './storage-test',
  PAYMENT_PROVIDER: 'local',
  MAIL_PROVIDER: 'local',
  MAIL_DAILY_CAP: 90,
  MAIL_PAUSED: false,
  STRIPE_TAX: false,
};

let database: ReturnType<typeof createDatabase> | undefined;
/** One pool for each test file, opened only when used. */
export function testDatabase() {
  database ??= createDatabase(testDatabaseUrl());
  return database;
}

export async function emptyTables(db: Orm) {
  await db.execute(
    sql`truncate users, sessions, verification_codes, rate_limits, companies, company_domains, rides, route_options, entitlements, webhook_events cascade`,
  );
}

export function dependencies(overrides: Partial<AppDependencies> = {}): AppDependencies {
  return {
    config: testConfig,
    logger: createLogger('silent'),
    db: testDatabase().orm,
    pingDatabase: async () => {},
    ...overrides,
  };
}

export async function serve(overrides: Partial<AppDependencies> = {}) {
  const app = createApp(dependencies(overrides));
  const server = createServer(app);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  return {
    request: (path: string, init?: RequestInit) => fetch(`http://127.0.0.1:${port}${path}`, init),
    close: () => new Promise<void>((done) => void server.close(() => done())),
  };
}
