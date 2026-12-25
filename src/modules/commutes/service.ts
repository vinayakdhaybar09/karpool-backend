import { eq } from 'drizzle-orm';
import type { Orm } from '../../db/client.ts';
import { commutes, type StoredPlace } from '../../db/schema.ts';
import { HttpError } from '../../http/errors.ts';
import type { Commute } from './schemas.ts';

const MIN_TRIP_METERS = 200;

/** Great-circle distance. Good enough to tell two addresses apart. */
export function metersBetween(a: StoredPlace, b: StoredPlace): number {
  const rad = Math.PI / 180;
  const dLat = (b.latitude - a.latitude) * rad;
  const dLng = (b.longitude - a.longitude) * rad;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.latitude * rad) * Math.cos(b.latitude * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.sqrt(h));
}

const stored = ({ id, name, address, latitude, longitude }: StoredPlace): StoredPlace => ({
  id,
  name,
  address,
  latitude,
  longitude,
});

/** `onChange` posts the person's daily rides right after a save. */
export function createCommuteService(db: Orm, onChange?: (userId: string) => Promise<void>) {
  const find = async (userId: string): Promise<Commute | undefined> => {
    const [row] = await db.select().from(commutes).where(eq(commutes.userId, userId));
    if (!row) return undefined;
    return {
      home: { ...row.home, kind: 'home' },
      office: { ...row.office, kind: 'office' },
      leaveHome: row.leaveHome,
      leaveOffice: row.leaveOffice,
      days: row.days as Commute['days'],
      timeZone: row.timeZone,
      seats: row.seats ?? undefined,
      pricePerSeat: row.priceCents,
      morningOn: row.morningOn,
      eveningOn: row.eveningOn,
    };
  };

  return {
    find,

    async save(userId: string, commute: Commute): Promise<Commute> {
      if (metersBetween(commute.home, commute.office) < MIN_TRIP_METERS) {
        throw new HttpError(400, 'Home and office are too close. Check both addresses.');
      }
      // A field left out keeps its saved value.
      const value = {
        home: stored(commute.home),
        office: stored(commute.office),
        leaveHome: commute.leaveHome,
        leaveOffice: commute.leaveOffice,
        days: [...new Set(commute.days)],
        timeZone: commute.timeZone,
        ...(commute.seats !== undefined && { seats: commute.seats }),
        ...(commute.pricePerSeat !== undefined && { priceCents: commute.pricePerSeat }),
        ...(commute.morningOn !== undefined && { morningOn: commute.morningOn }),
        ...(commute.eveningOn !== undefined && { eveningOn: commute.eveningOn }),
      };
      await db
        .insert(commutes)
        .values({ userId, ...value })
        .onConflictDoUpdate({ target: commutes.userId, set: { ...value, updatedAt: new Date() } });
      await onChange?.(userId);
      return (await find(userId))!;
    },

    async remove(userId: string): Promise<void> {
      await db.delete(commutes).where(eq(commutes.userId, userId));
    },
  };
}

export type CommuteService = ReturnType<typeof createCommuteService>;
