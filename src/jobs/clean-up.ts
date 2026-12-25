import { and, eq, isNotNull, lt, or } from 'drizzle-orm';
import type { Orm } from '../db/client.ts';
import { rateLimits, rides, routeOptions, sessions, verificationCodes } from '../db/schema.ts';
import type { UploadService } from '../modules/uploads/service.ts';
import { addDays } from '../lib/zoned.ts';

const DAY = 24 * 3_600_000;

/**
 * Housekeeping, once a day: old codes, route options, sessions, rate-limit counters, and cancelled
 * daily rides whose day has passed, and photos that were sent but never saved. It looks across tables on purpose:
 * nothing here is read by anyone, it only removes what is no longer needed.
 */
export async function cleanUp(db: Orm, now: Date, uploads?: Pick<UploadService, 'removeUnused'>) {
  const codes = await db
    .delete(verificationCodes)
    .where(lt(verificationCodes.expiresAt, now))
    .returning({ id: verificationCodes.id });
  const routes = await db
    .delete(routeOptions)
    .where(lt(routeOptions.expiresAt, now))
    .returning({ id: routeOptions.id });
  const weekAgo = new Date(now.getTime() - 7 * DAY);
  const oldSessions = await db
    .delete(sessions)
    .where(
      or(
        lt(sessions.expiresAt, weekAgo),
        and(isNotNull(sessions.revokedAt), lt(sessions.revokedAt, weekAgo)),
      ),
    )
    .returning({ id: sessions.id });
  const counters = await db
    .delete(rateLimits)
    .where(lt(rateLimits.windowStart, new Date(now.getTime() - 2 * DAY)))
    .returning({ key: rateLimits.key });
  // A cancelled daily ride keeps its day taken, so it is not posted again. Once the day is over, it can go.
  const gone = await db
    .delete(rides)
    .where(
      and(
        eq(rides.status, 'cancelled'),
        isNotNull(rides.commuteDate),
        lt(rides.commuteDate, addDays(now.toISOString().slice(0, 10), -2)),
      ),
    )
    .returning({ id: rides.id });
  return {
    codes: codes.length,
    routeOptions: routes.length,
    sessions: oldSessions.length,
    counters: counters.length,
    dailyRides: gone.length,
    photos: (await uploads?.removeUnused()) ?? 0,
  };
}
