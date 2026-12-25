import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { Orm } from '../../db/client.ts';
import { rideRequests, ratings, rides } from '../../db/schema.ts';
import { HttpError } from '../../http/errors.ts';
import { RATING_WINDOW_MS } from './stats.ts';

const closed = () => new HttpError(409, 'You can no longer rate this ride.');

export function createRatingService(db: Orm, now: () => Date) {
  return {
    /**
     * One answer per person for each confirmed seat, until 7 days after the ride ended.
     * `null` means "We didn't ride": answered, but not a rating. The same answer twice is fine
     * (a slow connection); a different one is not.
     */
    async rate(userId: string, requestId: string, stars: number | null): Promise<void> {
      const gone = () => new HttpError(404, 'This request no longer exists.');
      if (!z.uuid().safeParse(requestId).success) throw gone();
      await db.transaction(async (tx: Orm) => {
        const [found] = await tx
          .select({
            request: rideRequests,
            offerUser: rides.userId,
            offerStatus: rides.status,
            endedAt: rides.endedAt,
          })
          .from(rideRequests)
          .innerJoin(rides, eq(rides.id, rideRequests.offerRideId))
          .where(eq(rideRequests.id, requestId));
        if (!found) throw gone();
        const [seek] = await tx
          .select({ userId: rides.userId })
          .from(rides)
          .where(eq(rides.id, found.request.seekRideId));
        if (!seek) throw gone();
        const driver = found.offerUser;
        const rider = seek.userId;
        // Someone else's request looks the same as one that does not exist.
        if (userId !== driver && userId !== rider) throw gone();
        if (
          found.request.status !== 'accepted' ||
          found.offerStatus !== 'completed' ||
          !found.endedAt ||
          now().getTime() > found.endedAt.getTime() + RATING_WINDOW_MS
        ) {
          throw closed();
        }
        const rateeId = userId === driver ? rider : driver;
        const [added] = await tx
          .insert(ratings)
          .values({ requestId, raterId: userId, rateeId, stars })
          .onConflictDoNothing({ target: [ratings.requestId, ratings.raterId] })
          .returning({ id: ratings.id });
        if (added) return;
        const [before] = await tx
          .select({ stars: ratings.stars })
          .from(ratings)
          .where(and(eq(ratings.requestId, requestId), eq(ratings.raterId, userId)));
        if (before?.stars !== stars) throw closed();
      });
    },
  };
}

export type RatingService = ReturnType<typeof createRatingService>;
