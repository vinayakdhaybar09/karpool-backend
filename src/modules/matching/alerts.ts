import { transact } from '../../db/locks.ts';
import { and, eq, gt, isNull } from 'drizzle-orm';
import type { Orm } from '../../db/client.ts';
import { rides } from '../../db/schema.ts';
import type { NotificationService } from '../notifications/service.ts';
import { findMatches } from './repository.ts';

/** Rides posted this recently are looked at. Anything older was looked at on an earlier run. */
const LOOKBACK_MS = 15 * 60_000;
const MAX_NEW = 200;

export interface AlertDependencies {
  db: Orm;
  notifications: Pick<NotificationService, 'notify'>;
  now: () => Date;
}

/**
 * Tells people when a ride that fits theirs has just been posted: "New match".
 * At most one a day for each ride (decision A8), because daily rides are posted in bulk.
 * Safe to run twice: the notification's key says the same thing only once.
 */
export function createMatchAlerts(deps: AlertDependencies) {
  const { db, notifications, now } = deps;

  return {
    async run(): Promise<number> {
      const at = now();
      const day = at.toISOString().slice(0, 10);
      const fresh = await db
        .select({ id: rides.id, kind: rides.kind, poolType: rides.poolType })
        .from(rides)
        .where(
          and(
            eq(rides.status, 'upcoming'),
            isNull(rides.startedAt),
            gt(rides.createdAt, new Date(at.getTime() - LOOKBACK_MS)),
            gt(rides.departAt, at),
          ),
        )
        .limit(MAX_NEW);

      let sent = 0;
      for (const ride of fresh) {
        // A new seat request fits cars and, with a work email, motorcycles.
        const pools = ride.kind === 'offer' ? [ride.poolType] : (['car', 'bike'] as const);
        const others = new Set<string>();
        for (const pool of pools) {
          const rows = await findMatches(db, { rideId: ride.id, kind: ride.kind }, pool, at);
          for (const row of rows) others.add(row.rideId);
        }
        for (const otherId of others) {
          sent += await transact(db, async (tx: Orm) => {
            const [other] = await tx.select().from(rides).where(eq(rides.id, otherId));
            if (!other || other.status !== 'upcoming' || other.startedAt) return 0;
            const stored = await notifications.notify(tx, {
              userId: other.userId,
              kind: 'match',
              rideId: other.id,
              title: 'New match',
              message: `A new ride fits your ride to ${other.toPlace.name}.`,
              dedupeKey: `match:${other.id}:${day}`,
            });
            return stored ? 1 : 0;
          });
        }
      }
      return sent;
    },
  };
}

export type MatchAlerts = ReturnType<typeof createMatchAlerts>;
