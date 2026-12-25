import type { RoadStep } from '../../db/schema.ts';
import type { Point } from '../../lib/geo.ts';
import { HttpError } from '../../http/errors.ts';
import { shortName } from '../../lib/names.ts';
import { photoPath } from '../uploads/keys.ts';
import type { WorkEmailService } from '../companies/service.ts';
import type { RideService } from '../rides/service.ts';
import { shownRating } from '../ratings/stats.ts';
import { findMatches, type MatchRow } from './repository.ts';
import type { Match } from './schemas.ts';
import { eq } from 'drizzle-orm';
import type { Orm } from '../../db/client.ts';
import { rides as rideTable, type StoredStop } from '../../db/schema.ts';

export interface MatchingDependencies {
  db: Orm;
  rides: Pick<RideService, 'open'>;
  workEmail: Pick<WorkEmailService, 'hasWorkEmail'>;
  now: () => Date;
}

/** The road a stop is on, from the names saved with the route. */
function roadAt(roads: RoadStep[], alongM: number, fullLengthM: number, fallback: string) {
  const total = roads.reduce((sum, r) => sum + r.distanceM, 0);
  if (!total) return fallback;
  const target = (alongM / fullLengthM) * total;
  let walked = 0;
  for (const road of roads) {
    walked += road.distanceM;
    if (target <= walked) return road.name || fallback;
  }
  return roads.at(-1)?.name || fallback;
}

/** What one person sees of another's ride. Pure: the same rows always give the same answer. */
export function shapeMatch(row: MatchRow, viewerNeedsSeat: boolean, now: Date): Match {
  const stop = (kind: 'pick' | 'drop', fallback: string): Match['pickup'] => {
    const along = kind === 'pick' ? row.pickAlongM : row.dropAlongM;
    return {
      name:
        (kind === 'pick' ? row.pickName : row.dropName) ??
        roadAt(row.roads, row.cutM + along, row.fullLengthM, fallback),
      latitude: kind === 'pick' ? row.pickLat : row.dropLat,
      longitude: kind === 'pick' ? row.pickLng : row.dropLng,
      distanceM: Math.round((kind === 'pick' ? row.pickDistanceM : row.dropDistanceM) / 10) * 10,
      alongM: Math.round(along),
      at: (kind === 'pick' ? row.pickAt : row.dropAt).toISOString(),
    };
  };
  const line: Point[] | undefined = row.openLine
    ? (JSON.parse(row.openLine).coordinates as [number, number][]).map(([longitude, latitude]) => ({
        latitude,
        longitude,
      }))
    : undefined;
  const area = (p: Point) => ({ name: '', ...p, area: true });
  const activeSince = row.lastActiveAt ?? row.joinedAt;
  return {
    id: row.rideId,
    personId: row.personId,
    name: shortName(row.firstName, row.lastName),
    company: row.company ?? undefined,
    role: row.role ?? undefined,
    photoUrl: photoPath(row.photoKey),
    // Shown only from the third rating. A tier is never shown.
    ...shownRating(row.reviews, row.ratingAvg),
    workEmailVerified: row.verified,
    lastActiveMins: Math.max(0, Math.round((now.getTime() - activeSince.getTime()) / 60_000)),
    completedRides: row.completed,
    departAt: row.departAt.toISOString(),
    pricePerSeat: row.priceCents ?? 0,
    seats: row.seats,
    // A driver is never told where a rider starts or ends, or the rider's line.
    ...(viewerNeedsSeat &&
      line && {
        from: area(line[0]!),
        to: area(line.at(-1)!),
        route: line,
      }),
    pickup: stop('pick', 'Pickup point'),
    drop: stop('drop', 'Drop-off point'),
  };
}

export function createMatchingService(deps: MatchingDependencies) {
  const { db, rides, workEmail, now } = deps;
  const shape = (row: MatchRow, needsSeat: boolean) => shapeMatch(row, needsSeat, now());

  async function find(userId: string, rideId: string, pool: 'car' | 'bike') {
    const ride = await rides.open(userId, rideId);
    const needsSeat = ride.kind === 'request';
    if (!needsSeat && ride.seatsLeft < 1) return { ride, rows: [] as MatchRow[] };
    // A motorcycle ride needs a verified work email on both sides.
    if (needsSeat && pool === 'bike' && !(await workEmail.hasWorkEmail(userId))) {
      return { ride, rows: [] as MatchRow[] };
    }
    const rows = await findMatches(
      db,
      { rideId: ride.id, kind: ride.kind },
      needsSeat ? pool : ride.poolType,
      now(),
    );
    return { ride, rows };
  }

  /** The stops of a match, as saved with a request. */
  const stopsOf = (row: MatchRow): { pickup: StoredStop; drop: StoredStop } => {
    const { pickup, drop } = shape(row, false);
    const keep = ({ name, latitude, longitude, alongM, at }: Match['pickup']) => ({
      name,
      latitude,
      longitude,
      alongM,
      at,
    });
    return { pickup: keep(pickup), drop: keep(drop) };
  };

  return {
    /**
     * Does one other ride fit one of yours? Used before a request is sent. Rides that already have an
     * open request still count, so sending twice finds the first.
     */
    async candidate(userId: string, rideId: string, otherId: string) {
      const ride = await rides.open(userId, rideId);
      const [other] = await db
        .select({ poolType: rideTable.poolType })
        .from(rideTable)
        .where(eq(rideTable.id, otherId));
      if (!other) throw new HttpError(404, 'This ride is no longer available.');
      const needsSeat = ride.kind === 'request';
      if (!needsSeat && ride.seatsLeft < 1) return undefined;
      if (needsSeat && other.poolType === 'bike' && !(await workEmail.hasWorkEmail(userId))) {
        return undefined;
      }
      const [row] = await findMatches(
        db,
        { rideId: ride.id, kind: ride.kind },
        needsSeat ? other.poolType : ride.poolType,
        now(),
        { only: otherId, withOpenRequests: true },
      );
      return row && stopsOf(row);
    },

    /**
     * After an edit, does this waiting pair still fit? Runs inside the editing transaction,
     * from the rider's side, so it sees the change before it is saved for everyone.
     */
    async fits(executor: Orm, offerId: string, seekId: string) {
      const [offer] = await executor
        .select({ poolType: rideTable.poolType })
        .from(rideTable)
        .where(eq(rideTable.id, offerId));
      const [row] = await findMatches(
        executor,
        { rideId: seekId, kind: 'request' },
        offer?.poolType ?? 'car',
        now(),
        { only: offerId, withOpenRequests: true },
      );
      return row && stopsOf(row);
    },

    async matches(userId: string, rideId: string, pool: 'car' | 'bike'): Promise<Match[]> {
      const { ride, rows } = await find(userId, rideId, pool);
      return rows.map((row) => shape(row, ride.kind === 'request'));
    },

    /** An offer's riders come in one pool: its own vehicle. */
    async pools(userId: string, rideId: string) {
      const ride = await rides.open(userId, rideId);
      if (ride.kind === 'offer') {
        const { rows } = await find(userId, rideId, ride.poolType);
        return { car: 0, bike: 0, [ride.poolType]: rows.length } as { car: number; bike: number };
      }
      const [car, bike] = await Promise.all([
        find(userId, rideId, 'car'),
        find(userId, rideId, 'bike'),
      ]);
      return { car: car.rows.length, bike: bike.rows.length };
    },
  };
}

export type MatchingService = ReturnType<typeof createMatchingService>;
