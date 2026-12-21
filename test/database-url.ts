import { loadConfig, readEnvFile } from '../src/config.ts';

/** Tests wipe data, so they stop rather than touch the development database. */
export function testDatabaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  if (env === process.env) readEnvFile();
  const url = env.TEST_DATABASE_URL;
  if (!url) throw new Error('Set TEST_DATABASE_URL in .env. See README.md.');
  for (const other of [env.DATABASE_URL, env.DATABASE_DIRECT_URL]) {
    if (other && sameDatabase(url, other)) {
      throw new Error('TEST_DATABASE_URL points at the development database.');
    }
  }
  return loadConfig({ NODE_ENV: 'test', DATABASE_URL: url }).DATABASE_URL;
}

/** Neon's pooled and direct hosts lead to the same database. */
function sameDatabase(a: string, b: string): boolean {
  const key = (value: string) => {
    const url = new URL(value);
    return `${url.hostname.replace('-pooler.', '.')}:${url.port || '5432'}${url.pathname}`;
  };
  return key(a) === key(b);
}
