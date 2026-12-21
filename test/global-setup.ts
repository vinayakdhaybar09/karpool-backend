import { runMigrations } from '../src/db/migrate.ts';
import { testDatabaseUrl } from './database-url.ts';

export default async function setup() {
  await runMigrations(testDatabaseUrl());
}
