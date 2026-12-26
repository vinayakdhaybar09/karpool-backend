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
    /** `local` prints emails in the log. `resend` sends them (needs RESEND_API_KEY and EMAIL_FROM). */
    MAIL_PROVIDER: z.enum(['local', 'resend']).default('local'),
    RESEND_API_KEY: z.string().trim().min(1).optional(),
    /** `Karpool <onboarding@resend.dev>` until our own domain is verified in Resend. */
    EMAIL_FROM: z.string().trim().min(3).max(200).optional(),
    /** Most emails sent in a day, all people together. Resend's free plan allows 100. */
    MAIL_DAILY_CAP: z.coerce.number().int().min(1).max(100_000).default(90),
    /** A switch to stop all sending at once, without a deploy. */
    MAIL_PAUSED: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
    /** `local` is a test page on this server with no money. `stripe` opens Stripe Checkout. */
    PAYMENT_PROVIDER: z.enum(['local', 'stripe']).default('local'),
    /** Test keys start `sk_test_`. A live key is refused outside production. */
    STRIPE_SECRET_KEY: z.string().trim().min(1).optional(),
    /** From the webhook in the Stripe dashboard (`whsec_...`). Without it, only the return page confirms a payment. */
    STRIPE_WEBHOOK_SECRET: z.string().trim().min(1).optional(),
    /** Ask Stripe Tax to add sales tax. Needs Stripe Tax set up in the dashboard. */
    STRIPE_TAX: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
    MIN_APP_VERSION: z
      .string()
      .regex(/^\d+\.\d+\.\d+$/, 'must look like 1.0.0')
      .default('1.0.0'),
  })
  .superRefine((config, ctx) => {
    if (config.MAIL_PROVIDER === 'resend') {
      for (const name of ['RESEND_API_KEY', 'EMAIL_FROM'] as const) {
        if (!config[name]) {
          ctx.addIssue({
            code: 'custom',
            path: [name],
            message: 'is needed when MAIL_PROVIDER=resend',
          });
        }
      }
    }
    if (config.PAYMENT_PROVIDER === 'stripe' && !config.STRIPE_SECRET_KEY) {
      ctx.addIssue({
        code: 'custom',
        path: ['STRIPE_SECRET_KEY'],
        message: 'is needed when PAYMENT_PROVIDER=stripe',
      });
    }
    if (config.STRIPE_SECRET_KEY && /^(sk|rk)_live_/.test(config.STRIPE_SECRET_KEY)) {
      if (config.NODE_ENV !== 'production') {
        ctx.addIssue({
          code: 'custom',
          path: ['STRIPE_SECRET_KEY'],
          message: 'is a live key, which is allowed only in production',
        });
      }
    }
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
