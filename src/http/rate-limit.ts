import { sql } from 'drizzle-orm';
import type { Orm } from '../db/client.ts';
import { rateLimits } from '../db/schema.ts';
import { HttpError } from './errors.ts';

export interface Limit {
  max: number;
  windowMs: number;
}

/** Counts in PostgreSQL, so limits hold across restarts and several servers. */
export function createRateLimiter(db: Orm, now: () => Date) {
  return {
    /** Counts one use and refuses with 429 when over the limit. */
    async take(key: string, { max, windowMs }: Limit): Promise<void> {
      const windowStart = new Date(Math.floor(now().getTime() / windowMs) * windowMs);
      const [row] = await db
        .insert(rateLimits)
        .values({ key, windowStart })
        .onConflictDoUpdate({
          target: [rateLimits.key, rateLimits.windowStart],
          set: { count: sql`${rateLimits.count} + 1` },
        })
        .returning({ count: rateLimits.count });
      if (row && row.count > max) {
        throw new HttpError(429, 'Too many tries. Wait a while and try again.');
      }
    },
  };
}

export type RateLimiter = ReturnType<typeof createRateLimiter>;
