import { desc, eq } from 'drizzle-orm';
import type { Orm } from '../../db/client.ts';
import { notifications, rides, routeOptions, type StoredPlace } from '../../db/schema.ts';

/** For account deletion: rides and offered routes show where a person travels. */
export async function removeTravel(db: Orm, userId: string): Promise<void> {
  await db.delete(rides).where(eq(rides.userId, userId));
  await db.delete(routeOptions).where(eq(routeOptions.userId, userId));
  // What was said about their trips goes too.
  await db.delete(notifications).where(eq(notifications.userId, userId));
}

/** Ends and starts of your latest rides, newest first. */
export async function latestRidePlaces(db: Orm, userId: string): Promise<StoredPlace[]> {
  const rows = await db
    .select({ from: rides.fromPlace, to: rides.toPlace })
    .from(rides)
    .where(eq(rides.userId, userId))
    .orderBy(desc(rides.createdAt))
    .limit(20);
  return rows.flatMap((r) => [r.to, r.from]);
}
