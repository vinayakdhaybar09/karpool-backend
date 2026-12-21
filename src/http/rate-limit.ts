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

    /** True for the first use in the window. For quietly ignoring an early repeat. */
    async first(key: string, windowMs: number): Promise<boolean> {
      try {
        await this.take(key, { max: 1, windowMs });
        return true;
      } catch (error) {
        if (error instanceof HttpError && error.status === 429) return false;
        throw error;
      }
    },
  };
}

export type RateLimiter = ReturnType<typeof createRateLimiter>;
