import { z } from 'zod';

const databaseUrl = z
  .url({ protocol: /^postgres(ql)?$/, error: 'must be a postgres:// address' })
  // pg treats `require` as `verify-full` today and will weaken it in its next major version.
  .transform((url) => url.replace('sslmode=require', 'sslmode=verify-full'));

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'staging', 'production']),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  LOG_LEVEL: z.enum(['silent', 'error', 'warn', 'info', 'debug']).default('info'),
  DATABASE_URL: databaseUrl,
  /** Not through the pooler: for migrations and, later, background jobs. */
  DATABASE_DIRECT_URL: databaseUrl.optional(),
});

export type Config = z.infer<typeof schema>;

export class ConfigError extends Error {}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  // An empty line in .env means "not set".
  const set = Object.fromEntries(Object.entries(env).filter(([, value]) => value !== ''));
  const result = schema.safeParse(set);
  if (result.success) return result.data;
  // Names and reasons only: the values can be secrets.
  const problems = result.error.issues.map((issue) => {
    const name = issue.path.join('.');
    return `  ${name}: ${name in set ? issue.message : 'is missing'}`;
  });
  throw new ConfigError(`Check your .env file:\n${problems.join('\n')}`);
}

export function readEnvFile(): void {
  try {
    process.loadEnvFile('.env');
  } catch (error) {
    // Hosted servers set real environment variables and have no file.
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}
