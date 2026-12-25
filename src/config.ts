import { z } from 'zod';

export const databaseUrl = z
  .url({ protocol: /^postgres(ql)?$/, error: 'must be a postgres:// address' })
  // pg treats `require` as `verify-full` today and will weaken it in its next major version.
  .transform((url) => url.replace('sslmode=require', 'sslmode=verify-full'));

const schema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'staging', 'production']),
    PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    LOG_LEVEL: z.enum(['silent', 'error', 'warn', 'info', 'debug']).default('info'),
    DATABASE_URL: databaseUrl,
    /** Not through the pooler: for migrations and, later, background jobs. */
    DATABASE_DIRECT_URL: databaseUrl.optional(),
    /** Signs access tokens. Make one with `openssl rand -base64 48`. */
    JWT_SECRET: z.string().min(32, 'must be at least 32 characters'),
    ACCESS_TOKEN_MINUTES: z.coerce.number().int().min(1).max(60).default(15),
    /** A fixed sign-in code for development. Never accepted in production. */
    DEV_OTP_CODE: z
      .string()
      .regex(/^\d{4}$/, 'must be 4 digits')
      .optional(),
    /** OpenRouteService. Without a key, sample routes and places are used. */
    ORS_API_KEY: z.string().trim().min(1).optional(),
    ORS_BASE_URL: z.url().default('https://api.heigit.org'),
    /** Run the background jobs inside the API process. Set `false` to run them alone with `npm run worker`. */
    JOBS_IN_SERVER: z
      .enum(['true', 'false'])
      .default('true')
      .transform((v) => v === 'true'),
    /** Where the local file store keeps photos. Never used in production (Phase 10 adds S3). */
    STORAGE_DIR: z.string().trim().min(1).default('./storage'),
    MIN_APP_VERSION: z
      .string()
      .regex(/^\d+\.\d+\.\d+$/, 'must look like 1.0.0')
      .default('1.0.0'),
  })
  .superRefine((config, ctx) => {
    if (config.NODE_ENV === 'production' && config.DEV_OTP_CODE) {
      ctx.addIssue({
        code: 'custom',
        path: ['DEV_OTP_CODE'],
        message: 'is not allowed in production',
      });
    }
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
