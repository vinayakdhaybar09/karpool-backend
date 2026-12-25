import type { RoadStep } from '../../db/schema.ts';
import type { Point } from '../../lib/geo.ts';
import { shortName } from '../../lib/names.ts';
import type { WorkEmailService } from '../companies/service.ts';
import type { RideService } from '../rides/service.ts';
import { findMatches, type MatchRow } from './repository.ts';
import type { Match } from './schemas.ts';
import type { Orm } from '../../db/client.ts';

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

export function createMatchingService(deps: MatchingDependencies) {
  const { db, rides, workEmail, now } = deps;

  function shape(row: MatchRow, viewerNeedsSeat: boolean): Match {
    const stop = (kind: 'pick' | 'drop', fallback: string): Match['pickup'] => {
      const along = kind === 'pick' ? row.pickAlongM : row.dropAlongM;
      return {
        name: roadAt(row.roads, row.cutM + along, row.fullLengthM, fallback),
        latitude: kind === 'pick' ? row.pickLat : row.dropLat,
        longitude: kind === 'pick' ? row.pickLng : row.dropLng,
        distanceM: Math.round((kind === 'pick' ? row.pickDistanceM : row.dropDistanceM) / 10) * 10,
        alongM: Math.round(along),
        at: (kind === 'pick' ? row.pickAt : row.dropAt).toISOString(),
      };
    };
    const line: Point[] | undefined = row.openLine
      ? (JSON.parse(row.openLine).coordinates as [number, number][]).map(
          ([longitude, latitude]) => ({
            latitude,
            longitude,
          }),
        )
      : undefined;
    const area = (p: Point) => ({ name: '', ...p, area: true });
    const activeSince = row.lastActiveAt ?? row.joinedAt;
    return {
      id: row.rideId,
      personId: row.personId,
      name: shortName(row.firstName, row.lastName),
      company: row.company ?? undefined,
      role: row.role ?? undefined,
      // Ratings arrive in Phase 6, and are shown only from 3 of them. A tier is never shown.
      reviews: 0,
      workEmailVerified: row.verified,
      lastActiveMins: Math.max(0, Math.round((now().getTime() - activeSince.getTime()) / 60_000)),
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

  return {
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
