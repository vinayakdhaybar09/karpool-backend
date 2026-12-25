import { and, eq, inArray, or, sql } from 'drizzle-orm';
import type { Orm } from '../../db/client.ts';
import { lockRides, transact as runTransaction, type RideRow } from '../../db/locks.ts';
import { rideRequests, rides, users } from '../../db/schema.ts';
import { HttpError } from '../../http/errors.ts';
import { shortName } from '../../lib/names.ts';
import type { NotificationService } from '../notifications/service.ts';
import type { RideService } from '../rides/service.ts';

/** Keep both numbers equal to the app's src/features/rides/timing.ts. */
export const START_WINDOW_MS = 30 * 60_000;
export const AUTO_END_MS = 2 * 3_600_000;
/** The reminder goes out this long before departure. */
const REMINDER_MS = 60 * 60_000;
/** Jobs work in small batches, so one slow run never holds locks for long. */
const BATCH = 100;

export interface TripDependencies {
  db: Orm;
  rides: Pick<RideService, 'own'>;
  notifications: Pick<NotificationService, 'notify'>;
  now: () => Date;
}

/** The moment a ride closes by itself: two hours after it started, or after it was due to leave. */
export const autoEndAt = (ride: Pick<RideRow, 'startedAt' | 'departAt'>) =>
  new Date((ride.startedAt ?? ride.departAt).getTime() + AUTO_END_MS);

export function createTripService(deps: TripDependencies) {
  const { db, notifications, now } = deps;
  const transact = <T>(run: (tx: Orm) => Promise<T>) => runTransaction(db, run);

  async function nameOf(tx: Orm, userId: string): Promise<string> {
    const [row] = await tx
      .select({ first: users.firstName, last: users.lastName })
      .from(users)
      .where(eq(users.id, userId));
    return row ? shortName(row.first, row.last) : 'Someone';
  }

  /** Every notification names only the reader's own ride and place. */
  async function tell(
    tx: Orm,
    ride: Pick<RideRow, 'id' | 'userId' | 'toPlace'>,
    kind: 'started' | 'rate' | 'reminder',
    title: string,
    message: (place: string) => string,
    key: string,
  ): Promise<boolean> {
    return notifications.notify(tx, {
      userId: ride.userId,
      kind,
      rideId: ride.id,
      title,
      message: message(ride.toPlace.name),
      dedupeKey: `${key}:${ride.userId}`,
    });
  }

  /** The seat requests of a driver's ride that are confirmed, with the rider's ride. */
  async function seatsOf(tx: Orm, offerId: string) {
    return tx
      .select({ requestId: rideRequests.id, seekRideId: rideRequests.seekRideId })
      .from(rideRequests)
      .where(and(eq(rideRequests.offerRideId, offerId), eq(rideRequests.status, 'accepted')));
  }

  /** Locks the driver's ride and every confirmed rider's ride, and reads the seats again under the lock. */
  async function lockTrip(tx: Orm, offerId: string) {
    const first = await seatsOf(tx, offerId);
    const locked = await lockRides(tx, [offerId, ...first.map((s) => s.seekRideId)]);
    // While we waited, a seat may have been cancelled. Accepting needs the driver's ride, which we hold.
    const seats = await seatsOf(tx, offerId);
    const offer = locked.get(offerId);
    return { offer, seats, locked };
  }

  /** Waiting requests on a ride that is over can never be answered. */
  async function expireWaiting(tx: Orm, rideId: string) {
    await tx
      .update(rideRequests)
      .set({ status: 'expired' })
      .where(
        and(
          or(eq(rideRequests.offerRideId, rideId), eq(rideRequests.seekRideId, rideId)),
          eq(rideRequests.status, 'waiting'),
        ),
      );
  }

  /**
   * Closes a trip: the driver's ride and every confirmed rider's ride become completed together,
   * and everyone is asked to rate. Called with the rides already locked.
   */
  async function complete(
    tx: Orm,
    offer: RideRow,
    seats: { requestId: string; seekRideId: string }[],
    locked: Map<string, RideRow>,
    at: Date,
  ) {
    const ids = [offer.id, ...seats.map((s) => s.seekRideId)];
    await tx
      .update(rides)
      .set({ status: 'completed', endedAt: at })
      .where(and(inArray(rides.id, ids), eq(rides.status, 'upcoming')));
    await expireWaiting(tx, offer.id);
    const driverName = await nameOf(tx, offer.userId);
    const riders: string[] = [];
    for (const seat of seats) {
      const seek = locked.get(seat.seekRideId);
      if (!seek) continue;
      riders.push(await nameOf(tx, seek.userId));
      await tell(
        tx,
        seek,
        'rate',
        `Rate your ride with ${driverName}`,
        (place) => `How was your ride to ${place}?`,
        `rate:${seek.id}`,
      );
    }
    if (riders.length) {
      await tell(
        tx,
        offer,
        'rate',
        `Rate your ride with ${riders.join(' and ')}`,
        (place) => `How was your ride to ${place}?`,
        `rate:${offer.id}`,
      );
    }
  }

  /** Closes a ride nobody joined: it did not happen. A daily ride nobody joined is not worth keeping. */
  async function expire(tx: Orm, ride: RideRow) {
    await expireWaiting(tx, ride.id);
    if (ride.commuteDate) {
      await tx.delete(rides).where(eq(rides.id, ride.id));
    } else {
      await tx.update(rides).set({ status: 'expired' }).where(eq(rides.id, ride.id));
    }
  }

  const isGone = (ride: RideRow | undefined): ride is undefined =>
    !ride || ride.status !== 'upcoming';

  async function ownOffer(userId: string, id: string): Promise<RideRow> {
    const ride = await deps.rides.own(userId, id);
    if (ride.kind !== 'offer') throw new HttpError(403, 'Only the driver can do this.');
    return ride;
  }

  return {
    /** The driver sets off. Every confirmed rider's ride starts too, and they are told. */
    async start(userId: string, id: string): Promise<void> {
      const mine = await ownOffer(userId, id);
      await transact(async (tx) => {
        const { offer, seats, locked } = await lockTrip(tx, mine.id);
        if (isGone(offer)) throw new HttpError(409, 'This ride is already closed.');
        if (offer.startedAt) throw new HttpError(409, 'This ride has already started.');
        if (!seats.length) throw new HttpError(409, 'Accept a rider first.');
        const gap = Math.abs(now().getTime() - offer.departAt.getTime());
        if (gap > START_WINDOW_MS) {
          throw new HttpError(409, 'You can only start close to the departure time.');
        }
        const at = now();
        const ids = [offer.id, ...seats.map((s) => s.seekRideId)];
        await tx
          .update(rides)
          .set({ startedAt: at })
          .where(and(inArray(rides.id, ids), eq(rides.status, 'upcoming')));
        // Nobody else can join a ride that has left.
        await expireWaiting(tx, offer.id);
        const name = await nameOf(tx, offer.userId);
        for (const seat of seats) {
          const seek = locked.get(seat.seekRideId);
          if (!seek) continue;
          await tell(
            tx,
            seek,
            'started',
            `${name} started the ride`,
            (place) => `Your ride to ${place} is on its way.`,
            `started:${seek.id}`,
          );
        }
      });
    },

    /** The driver arrives. The trip ends for everyone, and everyone is asked to rate. */
    async end(userId: string, id: string): Promise<void> {
      const mine = await ownOffer(userId, id);
      await transact(async (tx) => {
        const { offer, seats, locked } = await lockTrip(tx, mine.id);
        if (isGone(offer)) throw new HttpError(409, 'This ride is already closed.');
        if (!offer.startedAt) throw new HttpError(409, 'Start the ride first.');
        await complete(tx, offer, seats, locked, now());
      });
    },

    /**
     * Closes rides nobody ended. A ride nobody started closes 2 hours after it was due to leave,
     * and a started one 2 hours after it started: completed if someone was confirmed, otherwise
     * it did not happen. Safe to run twice, and while a driver ends the same ride by hand.
     */
    async settle(): Promise<number> {
      let closed = 0;
      for (;;) {
        const at = now();
        const cutoff = new Date(at.getTime() - AUTO_END_MS);
        const due = await db.execute(sql`
          select r.id from rides r
          where r.status = 'upcoming'
            and (case when r.started_at is not null then r.started_at else r.depart_at end) <= ${cutoff.toISOString()}::timestamptz
            and (r.kind = 'offer' or not exists (
              select 1 from ride_requests q where q.seek_ride_id = r.id and q.status = 'accepted'))
          order by r.depart_at, r.id
          limit ${BATCH}`);
        const ids = (due.rows as { id: string }[]).map((r) => r.id);
        let progress = 0;
        for (const id of ids) {
          progress += await transact(async (tx) => {
            const [first] = await tx.select().from(rides).where(eq(rides.id, id));
            if (!first || first.status !== 'upcoming') return 0;
            if (first.kind === 'request') {
              const ride = (await lockRides(tx, [id])).get(id);
              if (isGone(ride) || autoEndAt(ride) > at) return 0;
              await expire(tx, ride);
              return 1;
            }
            const { offer, seats, locked } = await lockTrip(tx, id);
            // Read again under the lock: the driver may have ended it a moment ago.
            if (isGone(offer) || autoEndAt(offer) > at) return 0;
            if (offer.startedAt || seats.length) {
              await complete(tx, offer, seats, locked, autoEndAt(offer));
            } else {
              await expire(tx, offer);
            }
            return 1;
          });
        }
        closed += progress;
        // A short or stuck batch is the end: whatever is left would be tried again next minute.
        if (ids.length < BATCH || progress === 0) return closed;
      }
    },

    /** One reminder an hour before departure, to both people on a confirmed ride. */
    async remind(): Promise<number> {
      const at = now();
      const soon = await db.execute(sql`
        select distinct r.id, r.user_id
        from rides r
        join ride_requests q on q.status = 'accepted' and (q.offer_ride_id = r.id or q.seek_ride_id = r.id)
        where r.status = 'upcoming' and r.started_at is null
          and r.depart_at > ${at.toISOString()}::timestamptz
          and r.depart_at <= ${new Date(at.getTime() + REMINDER_MS).toISOString()}::timestamptz
          and not exists (select 1 from notifications n where n.dedupe_key = 'reminder:' || r.id || ':' || r.user_id)
        limit ${BATCH * 5}`);
      let sent = 0;
      for (const { id } of soon.rows as { id: string; user_id: string }[]) {
        sent += await transact(async (tx) => {
          const [ride] = await tx.select().from(rides).where(eq(rides.id, id));
          if (!ride || ride.status !== 'upcoming' || ride.startedAt) return 0;
          const stored = await tell(
            tx,
            ride,
            'reminder',
            'Your ride is coming up',
            (place) => `Your ride to ${place} leaves in about an hour.`,
            `reminder:${ride.id}`,
          );
          return stored ? 1 : 0;
        });
      }
      return sent;
    },
  };
}

export type TripService = ReturnType<typeof createTripService>;
