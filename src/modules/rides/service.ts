import { transact } from '../../db/locks.ts';
import { and, asc, desc, eq, gt, lt, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Orm } from '../../db/client.ts';
import { rides, type StoredPlace } from '../../db/schema.ts';
import { distanceM, trimPath, type Point } from '../../lib/geo.ts';
import { HttpError } from '../../http/errors.ts';
import type { WorkEmailService } from '../companies/service.ts';
import type { PlacesService } from '../places/service.ts';
import type { PrimeService } from '../prime/service.ts';
import type { UserService } from '../users/service.ts';
import { suggestPrice } from './pricing.ts';
import type { NewRide, RidePatch, RideResponse } from './schemas.ts';

export type RideRow = typeof rides.$inferSelect;

/** A departure this far back is still within the app's "±15 min". */
const GRACE_MS = 15 * 60_000;
/** One person cannot be on two trips this close together. */
const OVERLAP_MS = 30 * 60_000;
const MIN_TRIP_METERS = 200;
/** Saved coordinates and the ones sent back may differ by rounding. */
const SAME_POINT_METERS = 30;
const MAX_SEATS = { car: 4, bike: 1 };

/**
 * What requests must do when a ride changes. The requests module fills this in
 * (it needs this service, so it cannot be passed in directly).
 */
export interface RideHooks {
  /** People with a waiting or confirmed request on the ride. */
  affected(rideId: string): Promise<number>;
  /** Marks the ride cancelled and closes its requests, in one transaction. */
  cancelRide(ride: RideRow): Promise<void>;
  /** Inside the editing transaction: tells people with waiting requests, closes those that no longer fit. */
  edited(tx: Orm, before: RideRow, after: RideRow): Promise<void>;
}

export interface RideDependencies {
  db: Orm;
  places: PlacesService;
  prime: PrimeService;
  users: UserService;
  workEmail: Pick<WorkEmailService, 'hasWorkEmail'>;
  hooks: RideHooks;
  now: () => Date;
}

const stored = ({ id, name, address, latitude, longitude }: StoredPlace): StoredPlace => ({
  id,
  name,
  address,
  latitude,
  longitude,
});

const sameStops = (a: Point[], b: Point[]) =>
  a.length === b.length && a.every((p, i) => distanceM(p, b[i]!) <= SAME_POINT_METERS);

export function toResponse(row: RideRow): RideResponse {
  return {
    id: row.id,
    kind: row.kind,
    status: row.status === 'cancelled' ? 'expired' : row.status,
    poolType: row.poolType,
    from: row.fromPlace,
    to: row.toPlace,
    via: row.via || undefined,
    viaPoints: row.viaPoints.length ? row.viaPoints : undefined,
    route: row.line,
    distanceM: row.distanceM,
    departAt: row.departAt.toISOString(),
    seats: row.seats,
    seatsLeft: row.seatsLeft,
    startedAt: row.startedAt?.toISOString(),
    endedAt: row.endedAt?.toISOString(),
    pricePerSeat: row.priceCents ?? undefined,
  };
}

export function createRideService(deps: RideDependencies) {
  const { db, places, prime, users, workEmail, hooks, now } = deps;

  /** Someone else's ride looks the same as one that does not exist. */
  async function ownRide(userId: string, id: string): Promise<RideRow> {
    const [row] = z.uuid().safeParse(id).success
      ? await db
          .select()
          .from(rides)
          .where(and(eq(rides.id, id), eq(rides.userId, userId)))
      : [];
    if (!row || row.status === 'cancelled') {
      throw new HttpError(404, 'This ride no longer exists.');
    }
    return row;
  }

  async function changeable(userId: string, id: string) {
    const row = await ownRide(userId, id);
    if (row.status !== 'upcoming') throw new HttpError(409, 'This ride is already closed.');
    if (row.startedAt) throw new HttpError(409, 'This ride has already started.');
    return row;
  }

  /** A driver needs the vehicle they offer; a motorcycle also needs a verified work email. */
  async function checkVehicle(userId: string, poolType: 'car' | 'bike') {
    if (!(await users.hasVehicle(userId, poolType))) {
      throw new HttpError(409, `Add your ${poolType === 'bike' ? 'motorcycle' : 'car'} first.`);
    }
    if (poolType === 'bike' && !(await workEmail.hasWorkEmail(userId))) {
      throw new HttpError(409, 'Verify your work email to offer motorcycle rides.');
    }
  }

  function checkTime(departAt: Date) {
    if (departAt.getTime() < now().getTime() - GRACE_MS) {
      throw new HttpError(400, 'That time has passed. Choose a new one.');
    }
  }

  /** A person cannot drive or ride twice within 30 minutes of the same time. */
  async function checkFree(
    executor: Pick<Orm, 'select'>,
    userId: string,
    departAt: Date,
    ignoreId?: string,
  ) {
    const [clash] = await executor
      .select({ id: rides.id })
      .from(rides)
      .where(
        and(
          eq(rides.userId, userId),
          eq(rides.status, 'upcoming'),
          gt(rides.departAt, new Date(departAt.getTime() - OVERLAP_MS)),
          lt(rides.departAt, new Date(departAt.getTime() + OVERLAP_MS)),
          ignoreId ? ne(rides.id, ignoreId) : undefined,
        ),
      )
      .limit(1);
    if (clash) {
      throw new HttpError(
        409,
        'You already have a ride within 30 minutes of this time. Choose a different time or cancel that ride.',
      );
    }
  }

  async function routeFrom(userId: string, token: string | undefined, stops: Point[]) {
    const route = token ? await places.routeFor(userId, token) : undefined;
    // A route for another trip would set the wrong price limit.
    if (!route || !sameStops(route.stops, stops)) {
      throw new HttpError(400, 'Choose the route again.');
    }
    const { line, distanceM: length, durationS, via, roads } = route;
    return { line, openLine: trimPath(line), distanceM: length, durationS, via, roads };
  }

  /** Seats and price. A seat request is one seat with no price. */
  function terms(
    kind: 'offer' | 'request',
    poolType: 'car' | 'bike',
    length: number,
    seats: number,
    price: number | undefined,
    saved?: number | null,
  ) {
    if (kind === 'request') return { seats: 1, seatsLeft: 1, priceCents: null };
    if (seats > MAX_SEATS[poolType]) {
      throw new HttpError(400, `You can offer ${MAX_SEATS[poolType]} seat on a motorcycle.`);
    }
    const { min, max, suggested } = suggestPrice(length, seats);
    if (price !== undefined && (price < min || price > max)) {
      const dollars = (cents: number) => `$${(cents / 100).toFixed(2)}`;
      throw new HttpError(400, `Choose a price from ${dollars(min)} to ${dollars(max)} a seat.`);
    }
    const priceCents = price ?? Math.min(max, Math.max(min, saved ?? suggested));
    return { seats, seatsLeft: seats, priceCents };
  }

  return {
    /** One of your own open rides, for matching. Anything else is "no longer exists". */
    async open(userId: string, id: string) {
      const row = await ownRide(userId, id);
      if (row.status !== 'upcoming' || row.startedAt) {
        throw new HttpError(404, 'This ride no longer exists.');
      }
      return { id: row.id, kind: row.kind, poolType: row.poolType, seatsLeft: row.seatsLeft };
    },

    /** Any of your own rides that has not been cancelled, whatever its state. */
    async own(userId: string, id: string) {
      return ownRide(userId, id);
    },

    async list(userId: string, status: 'upcoming' | 'completed' | 'expired') {
      const rows = await db
        .select()
        .from(rides)
        .where(and(eq(rides.userId, userId), eq(rides.status, status)))
        .orderBy(status === 'upcoming' ? asc(rides.departAt) : desc(rides.departAt))
        .limit(200);
      return rows.map(toResponse);
    },

    async create(userId: string, input: NewRide): Promise<RideResponse> {
      await prime.requireAccess(userId);
      const departAt = new Date(input.departAt);
      checkTime(departAt);
      if (distanceM(input.from, input.to) < MIN_TRIP_METERS) {
        throw new HttpError(400, 'Start and end are the same place.');
      }
      // A seat request is always for a car seat.
      const poolType = input.kind === 'offer' ? input.poolType : 'car';
      if (input.kind === 'offer') await checkVehicle(userId, poolType);
      const viaPoints = (input.viaPoints ?? []).map(stored);
      const stops = [input.from, ...viaPoints, input.to];

      const route = await routeFrom(userId, input.routeToken, stops);
      const values = {
        userId,
        kind: input.kind,
        poolType,
        fromPlace: stored(input.from),
        toPlace: stored(input.to),
        fromPoint: input.from,
        toPoint: input.to,
        viaPoints,
        departAt,
        createdAt: now(),
        ...route,
        ...terms(input.kind, poolType, route.distanceM, input.seats, input.pricePerSeat),
      };

      // Tapping "Post" again on a slow connection must not post twice.
      return transact(db, async (tx) => {
        // One post at a time for a person, so two arriving together cannot both get through.
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${userId}))`);
        const recent = await tx
          .select()
          .from(rides)
          .where(
            and(
              eq(rides.userId, userId),
              eq(rides.status, 'upcoming'),
              eq(rides.kind, input.kind),
              eq(rides.poolType, poolType),
              eq(rides.departAt, departAt),
              gt(rides.createdAt, new Date(now().getTime() - 60_000)),
            ),
          );
        const same = recent.find((r) => sameStops([r.fromPlace, ...r.viaPoints, r.toPlace], stops));
        if (same) return toResponse(same);
        await checkFree(tx, userId, departAt);
        const [row] = await tx.insert(rides).values(values).returning();
        return toResponse(row!);
      });
    },

    async update(userId: string, id: string, patch: RidePatch): Promise<RideResponse> {
      const current = await changeable(userId, id);
      if (current.seatsLeft < current.seats) {
        throw new HttpError(
          409,
          'Someone is confirmed on this ride, so it cannot be changed. You can still cancel it.',
        );
      }
      const kind = patch.kind ?? current.kind;
      const poolType = kind === 'offer' ? (patch.poolType ?? current.poolType) : 'car';
      const from = patch.from ?? current.fromPlace;
      const to = patch.to ?? current.toPlace;
      const viaPoints = (patch.viaPoints ?? current.viaPoints).map(stored);
      if (distanceM(from, to) < MIN_TRIP_METERS) {
        throw new HttpError(400, 'Start and end are the same place.');
      }
      const departAt = patch.departAt ? new Date(patch.departAt) : current.departAt;
      if (departAt.getTime() !== current.departAt.getTime()) {
        checkTime(departAt);
        await checkFree(db, userId, departAt, current.id);
      }
      if (kind === 'offer' && (current.kind !== 'offer' || current.poolType !== poolType)) {
        await checkVehicle(userId, poolType);
      }

      const stops = [from, ...viaPoints, to];
      const unchanged = sameStops(
        [current.fromPlace, ...current.viaPoints, current.toPlace],
        stops,
      );
      const route =
        patch.routeToken || !unchanged
          ? await routeFrom(userId, patch.routeToken, stops)
          : undefined;

      const changes = {
        kind,
        poolType,
        fromPlace: stored(from),
        toPlace: stored(to),
        fromPoint: from,
        toPoint: to,
        viaPoints,
        departAt,
        edited: true,
        ...route,
        ...terms(
          kind,
          poolType,
          route?.distanceM ?? current.distanceM,
          patch.seats ?? current.seats,
          patch.pricePerSeat,
          current.priceCents,
        ),
      };
      return transact(db, async (tx) => {
        // Lock first: a seat accepted a moment ago must stop this edit.
        const [locked] = await tx
          .select()
          .from(rides)
          .where(eq(rides.id, current.id))
          .for('no key update');
        if (!locked || locked.status !== 'upcoming' || locked.startedAt) {
          throw new HttpError(409, 'This ride is already closed.');
        }
        if (locked.seatsLeft < locked.seats) {
          throw new HttpError(
            409,
            'Someone is confirmed on this ride, so it cannot be changed. You can still cancel it.',
          );
        }
        const [row] = await tx
          .update(rides)
          .set(changes)
          .where(eq(rides.id, current.id))
          .returning();
        await hooks.edited(tx, locked, row!);
        return toResponse(row!);
      });
    },

    /** Kept, not deleted: co-riders and history will need it. */
    async cancel(userId: string, id: string): Promise<void> {
      const ride = await changeable(userId, id);
      await hooks.cancelRide(ride);
    },

    async affected(userId: string, id: string) {
      const ride = await ownRide(userId, id);
      return { people: await hooks.affected(ride.id) };
    },
  };
}

export type RideService = ReturnType<typeof createRideService>;
