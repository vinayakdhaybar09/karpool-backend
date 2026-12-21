import { loadConfig, readEnvFile } from '../config.ts';
import { runMigrations } from './migrate.ts';

readEnvFile();
const config = loadConfig();
await runMigrations(config.DATABASE_DIRECT_URL ?? config.DATABASE_URL);
console.log('Database is up to date.');
