import { and, eq, inArray, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Orm } from '../../db/client.ts';
import { blocks, rideRequests, rides, users, type StoredStop } from '../../db/schema.ts';
import { HttpError } from '../../http/errors.ts';
import { shortName } from '../../lib/names.ts';
import type { WorkEmailService } from '../companies/service.ts';
import type { MatchingService } from '../matching/service.ts';
import type { NotificationService } from '../notifications/service.ts';
import type { PrimeService } from '../prime/service.ts';
import type { RideHooks, RideRow, RideService } from '../rides/service.ts';
import type { UserService } from '../users/service.ts';
import { listFor, peopleFor } from './repository.ts';
import type { RidePerson, RideRequest } from './schemas.ts';
import type { Role } from './view.ts';

type RequestRow = typeof rideRequests.$inferSelect;

export interface RequestDependencies {
  db: Orm;
  prime: Pick<PrimeService, 'requireAccess'>;
  users: Pick<UserService, 'hasVehicle'>;
  workEmail: Pick<WorkEmailService, 'hasWorkEmail'>;
  rides: Pick<RideService, 'open' | 'own'>;
  matching: Pick<MatchingService, 'candidate' | 'fits'>;
  notifications: Pick<NotificationService, 'notify'>;
  now: () => Date;
}

const gone = () => new HttpError(404, 'This request no longer exists.');
const unavailable = () => new HttpError(404, 'This ride is no longer available.');
const ACTIVE = ['waiting', 'accepted'] as const;

/** Postgres gave up one of two transactions that wanted the same rows. Safe to run again. */
function isDeadlock(error: unknown): boolean {
  const code = (e: unknown) => (e as { code?: string } | undefined)?.code;
  return ['40P01', '40001'].includes(
    code(error) ?? code((error as Error | undefined)?.cause) ?? '',
  );
}

export function createRequestService(deps: RequestDependencies) {
  const { db, prime, users: userService, workEmail, rides: rideService, now } = deps;

  async function transact<T>(run: (tx: Orm) => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await db.transaction(run);
      } catch (error) {
        if (attempt < 2 && isDeadlock(error)) continue;
        throw error;
      }
    }
  }

  /**
   * Locks rides, always in id order, so two people acting on the same pair of rides at once
   * wait for each other instead of both winning.
   *
   * "No key update", not "update": storing a notification checks the ride it points to, and that
   * check must not wait for a ride someone else has locked, or two accepts can wait for each other.
   */
  async function lockRides(tx: Orm, ids: string[]): Promise<Map<string, RideRow>> {
    const rows = await tx
      .select()
      .from(rides)
      .where(inArray(rides.id, [...new Set(ids)]))
      .orderBy(rides.id)
      .for('no key update');
    return new Map(rows.map((r) => [r.id, r]));
  }

  async function nameOf(tx: Orm, userId: string): Promise<string> {
    const [row] = await tx
      .select({ first: users.firstName, last: users.lastName })
      .from(users)
      .where(eq(users.id, userId));
    return row ? shortName(row.first, row.last) : 'Someone';
  }

  /** Tells one person, on their own ride, in words that use only their own places. */
  async function tell(
    tx: Orm,
    ride: Pick<RideRow, 'id' | 'userId' | 'toPlace'>,
    kind: 'request' | 'accepted' | 'declined' | 'cancelled' | 'changed',
    title: string,
    message: (place: string) => string,
    key: string,
  ) {
    await deps.notifications.notify(tx, {
      userId: ride.userId,
      kind,
      rideId: ride.id,
      title,
      message: message(ride.toPlace.name),
      dedupeKey: `${key}:${ride.userId}`,
    });
  }

  const roleOf = (userId: string, offer: RideRow): Role =>
    userId === offer.userId ? 'driver' : 'rider';

  /** Gives the seat back: the driver's seat comes back, and the rider's request is open again. */
  async function freeSeat(tx: Orm, req: RequestRow) {
    await tx
      .update(rides)
      .set({ seatsLeft: sql`least(${rides.seats}, ${rides.seatsLeft} + ${req.seats})` })
      .where(eq(rides.id, req.offerRideId));
    await tx
      .update(rides)
      .set({ seatsLeft: sql`${rides.seats}`, priceCents: null })
      .where(eq(rides.id, req.seekRideId));
  }

  async function ridesOf(tx: Orm, req: RequestRow) {
    const rows = await tx
      .select()
      .from(rides)
      .where(inArray(rides.id, [req.offerRideId, req.seekRideId]));
    return {
      offer: rows.find((r) => r.id === req.offerRideId),
      seek: rows.find((r) => r.id === req.seekRideId),
    };
  }

  /**
   * Closes every waiting request on a ride because something Karpool decided made it impossible:
   * the car filled up (the driver's doing) or the rider found a driver (the rider's). The person
   * who caused it already knows, so the other is told. A driver is never told why.
   */
  async function closeWaiting(
    tx: Orm,
    rideId: string,
    except: string,
    reason: 'ride_full' | 'found_ride',
  ) {
    const closed = await tx
      .update(rideRequests)
      .set({ status: 'declined', closeReason: reason })
      .where(
        and(
          or(eq(rideRequests.offerRideId, rideId), eq(rideRequests.seekRideId, rideId)),
          eq(rideRequests.status, 'waiting'),
        ),
      )
      .returning();
    for (const req of closed.filter((r) => r.id !== except)) {
      const { offer, seek } = await ridesOf(tx, req);
      if (!offer || !seek) continue;
      // The person to tell is on the other side of whoever caused this.
      const toTell = reason === 'ride_full' ? seek : offer;
      const actor = reason === 'ride_full' ? offer : seek;
      const name = await nameOf(tx, actor.userId);
      await tell(
        tx,
        toTell,
        'declined',
        reason === 'ride_full' ? 'Ride is full' : 'Request closed',
        (place) =>
          reason === 'ride_full'
            ? `${name}'s car is full, so your request for your ride to ${place} is closed.`
            : `${name}'s request for your ride to ${place} is closed.`,
        `closed:${req.id}`,
      );
    }
  }

  /** One answer to a request, with both rides locked and the request read again under the lock. */
  async function answer<T>(
    userId: string,
    id: string,
    act: (ctx: {
      tx: Orm;
      req: RequestRow;
      offer: RideRow;
      seek: RideRow;
      role: Role;
    }) => Promise<T>,
  ): Promise<T> {
    if (!z.uuid().safeParse(id).success) throw gone();
    return transact(async (tx) => {
      const [first] = await tx.select().from(rideRequests).where(eq(rideRequests.id, id));
      if (!first) throw gone();
      const locked = await lockRides(tx, [first.offerRideId, first.seekRideId]);
      // Read again: it may have changed while we waited for the lock.
      const [req] = await tx.select().from(rideRequests).where(eq(rideRequests.id, id));
      const offer = locked.get(first.offerRideId);
      const seek = locked.get(first.seekRideId);
      if (!req || !offer || !seek) throw gone();
      if (userId !== offer.userId && userId !== seek.userId) throw gone();
      return act({ tx, req, offer, seek, role: roleOf(userId, offer) });
    });
  }

  const notBegun = (...rows: RideRow[]) => {
    if (rows.some((r) => r.status !== 'upcoming' || r.startedAt)) {
      throw new HttpError(409, 'This ride is no longer open.');
    }
  };

  async function areBlocked(tx: Orm, a: string, b: string) {
    const [row] = await tx
      .select({ id: blocks.blockerId })
      .from(blocks)
      .where(
        or(
          and(eq(blocks.blockerId, a), eq(blocks.blockedId, b)),
          and(eq(blocks.blockerId, b), eq(blocks.blockedId, a)),
        ),
      )
      .limit(1);
    return !!row;
  }

  /** Ends the active requests of one ride because the ride is going away, and tells the other side. */
  async function closeRide(tx: Orm, ride: RideRow, markCancelled: boolean) {
    const active = await tx
      .select()
      .from(rideRequests)
      .where(
        and(
          or(eq(rideRequests.offerRideId, ride.id), eq(rideRequests.seekRideId, ride.id)),
          inArray(rideRequests.status, [...ACTIVE]),
        ),
      );
    const locked = await lockRides(tx, [
      ride.id,
      ...active.flatMap((r) => [r.offerRideId, r.seekRideId]),
    ]);
    const mine = locked.get(ride.id);
    if (!mine) return;
    // Read again: some may have been answered while we waited.
    const open = active.length
      ? await tx
          .select()
          .from(rideRequests)
          .where(
            and(
              inArray(
                rideRequests.id,
                active.map((r) => r.id),
              ),
              inArray(rideRequests.status, [...ACTIVE]),
            ),
          )
      : [];
    if (markCancelled) {
      if (open.some((r) => r.status === 'accepted') && mine.departAt.getTime() <= now().getTime()) {
        throw new HttpError(409, 'This ride has already left, so it cannot be cancelled.');
      }
      await tx.update(rides).set({ status: 'cancelled' }).where(eq(rides.id, ride.id));
    }
    const role: Role = mine.kind === 'offer' ? 'driver' : 'rider';
    const name = await nameOf(tx, mine.userId);
    for (const req of open) {
      const theirs = locked.get(role === 'driver' ? req.seekRideId : req.offerRideId);
      if (req.status === 'accepted') {
        await tx
          .update(rideRequests)
          .set({ status: 'cancelled', cancelledBy: role })
          .where(eq(rideRequests.id, req.id));
        await freeSeat(tx, req);
        if (theirs) {
          await tell(
            tx,
            theirs,
            'cancelled',
            'Ride cancelled',
            (place) => `${name} cancelled their ride. Your ride to ${place} is open again.`,
            `ride-cancelled:${req.id}`,
          );
        }
      } else {
        await tx.update(rideRequests).set({ status: 'expired' }).where(eq(rideRequests.id, req.id));
        if (theirs) {
          await tell(
            tx,
            theirs,
            'cancelled',
            'Ride cancelled',
            (place) =>
              `${name} cancelled their ride, so the request for your ride to ${place} is closed.`,
            `ride-cancelled:${req.id}`,
          );
        }
      }
    }
  }

  /** What the rides module calls when a ride is counted, cancelled or edited. */
  const hooks: RideHooks = {
    async affected(rideId) {
      const result = await db.execute(sql`
        select count(*)::int as n from ride_requests rr
        join rides c on c.id = case when rr.offer_ride_id = ${rideId}::uuid then rr.seek_ride_id else rr.offer_ride_id end
        join users u on u.id = c.user_id and u.deleted_at is null
        where (rr.offer_ride_id = ${rideId}::uuid or rr.seek_ride_id = ${rideId}::uuid)
          and rr.status in ('waiting', 'accepted')`);
      return Number((result.rows[0] as { n: number }).n);
    },

    async cancelRide(ride) {
      await transact(async (tx) => {
        const [fresh] = await tx.select().from(rides).where(eq(rides.id, ride.id));
        if (!fresh || fresh.status !== 'upcoming' || fresh.startedAt) {
          throw new HttpError(409, 'This ride is already closed.');
        }
        await closeRide(tx, fresh, true);
      });
    },

    async edited(tx, before, after) {
      const waiting = await tx
        .select()
        .from(rideRequests)
        .where(
          and(
            or(eq(rideRequests.offerRideId, after.id), eq(rideRequests.seekRideId, after.id)),
            eq(rideRequests.status, 'waiting'),
          ),
        );
      if (!waiting.length) return;
      const changedRole = before.kind !== after.kind || before.poolType !== after.poolType;
      const name = await nameOf(tx, after.userId);
      for (const req of waiting) {
        const otherId = req.offerRideId === after.id ? req.seekRideId : req.offerRideId;
        const [other] = await tx.select().from(rides).where(eq(rides.id, otherId));
        if (!other) continue;
        // An edit that changes the kind or vehicle can never fit; any other must still fit.
        const stops = changedRole
          ? undefined
          : await deps.matching.fits(tx, req.offerRideId, req.seekRideId);
        if (!stops) {
          await tx
            .update(rideRequests)
            .set({ status: 'expired' })
            .where(eq(rideRequests.id, req.id));
          await tell(
            tx,
            other,
            'changed',
            'Ride changed',
            (place) =>
              `${name} changed their ride, so the request for your ride to ${place} is closed.`,
            `edited:${req.id}:${after.updatedAt.getTime()}`,
          );
          continue;
        }
        await tx
          .update(rideRequests)
          .set({ pickup: stops.pickup, drop: stops.drop })
          .where(eq(rideRequests.id, req.id));
        await tell(
          tx,
          other,
          'changed',
          'Ride changed',
          (place) =>
            `${name} changed their ride. Check the time and route for your ride to ${place}.`,
          `edited:${req.id}:${after.updatedAt.getTime()}`,
        );
      }
    },
  };

  return {
    hooks,

    /** A seat request (rider) or an offer (driver) between your ride and another. Sending again finds the first. */
    async send(
      userId: string,
      rideId: string,
      matchId: string,
    ): Promise<{ id: string; status: RequestRow['status'] }> {
      const mine = await rideService.open(userId, rideId);
      if (!z.uuid().safeParse(matchId).success) throw unavailable();
      const role: Role = mine.kind === 'offer' ? 'driver' : 'rider';
      const [other] = await db.select().from(rides).where(eq(rides.id, matchId));
      if (!other || other.userId === userId) throw unavailable();
      if (await areBlocked(db, userId, other.userId)) throw unavailable();
      const offerId = role === 'driver' ? mine.id : other.id;
      const seekId = role === 'driver' ? other.id : mine.id;

      const existing = async (executor: Orm) => {
        const [row] = await executor
          .select()
          .from(rideRequests)
          .where(
            and(
              eq(rideRequests.offerRideId, offerId),
              eq(rideRequests.seekRideId, seekId),
              inArray(rideRequests.status, [...ACTIVE]),
            ),
          );
        return row;
      };
      const again = async (row: RequestRow) => {
        if (row.status === 'waiting' && row.sentBy !== role) {
          const name = await nameOf(db, other.userId);
          throw new HttpError(409, `${name} already asked you. Accept their request instead.`);
        }
        return { id: row.id, status: row.status };
      };
      const first = await existing(db);
      if (first) return again(first);

      await prime.requireAccess(userId);
      if (role === 'driver' && !(await userService.hasVehicle(userId, mine.poolType))) {
        throw new HttpError(
          409,
          `Add your ${mine.poolType === 'bike' ? 'motorcycle' : 'car'} first.`,
        );
      }
      const stops = await deps.matching.candidate(userId, rideId, matchId);
      if (!stops) throw unavailable();

      return transact(async (tx) => {
        const locked = await lockRides(tx, [mine.id, other.id]);
        const me = locked.get(mine.id);
        const them = locked.get(other.id);
        if (!me || !them) throw unavailable();
        if (
          [me, them].some((r) => r.status !== 'upcoming' || r.startedAt) ||
          them.kind === me.kind
        ) {
          throw unavailable();
        }
        const offer = role === 'driver' ? me : them;
        const seek = role === 'driver' ? them : me;
        if (offer.seatsLeft < 1) throw new HttpError(409, 'This ride is full.');
        if (seek.seatsLeft < 1) throw new HttpError(409, 'This rider already has a ride.');
        const [row] = await tx
          .insert(rideRequests)
          .values({
            offerRideId: offer.id,
            seekRideId: seek.id,
            sentBy: role,
            seats: seek.seats,
            pickup: stops.pickup,
            drop: stops.drop,
          })
          // Two taps at once: the database lets one through and the other finds it.
          .onConflictDoNothing()
          .returning();
        if (!row) {
          const found = await existing(tx);
          if (!found) throw unavailable();
          return { id: found.id, status: found.status };
        }
        const name = await nameOf(tx, userId);
        await tell(
          tx,
          them,
          'request',
          role === 'rider' ? 'New seat request' : 'A driver offered you a seat',
          (place) =>
            role === 'rider'
              ? `${name} asked for a seat on your ride to ${place}.`
              : `${name} offered you a seat on your ride to ${place}.`,
          `sent:${row.id}`,
        );
        return { id: row.id, status: row.status };
      });
    },

    async accept(userId: string, id: string): Promise<void> {
      await prime.requireAccess(userId);
      await answer(userId, id, async ({ tx, req, offer, seek, role }) => {
        if (req.sentBy === role) {
          throw new HttpError(403, 'Only the person who received this request can answer it.');
        }
        // A second tap on "Accept" finds it already done.
        if (req.status === 'accepted') return;
        if (req.status !== 'waiting') {
          throw new HttpError(409, 'This request is no longer waiting for an answer.');
        }
        notBegun(offer, seek);
        if (await areBlocked(tx, offer.userId, seek.userId)) throw gone();
        if (!(await userService.hasVehicle(offer.userId, offer.poolType))) {
          throw new HttpError(
            409,
            role === 'driver'
              ? `Add your ${offer.poolType === 'bike' ? 'motorcycle' : 'car'} first.`
              : 'This driver has no vehicle on file, so the seat cannot be confirmed.',
          );
        }
        if (
          offer.poolType === 'bike' &&
          !(
            (await workEmail.hasWorkEmail(offer.userId)) &&
            (await workEmail.hasWorkEmail(seek.userId))
          )
        ) {
          throw new HttpError(409, 'Motorcycle rides need a verified work email on both sides.');
        }
        if (seek.seatsLeft < 1) {
          throw new HttpError(
            409,
            role === 'driver'
              ? 'This rider already has a ride.'
              : 'You already have a driver for this ride.',
          );
        }
        if (offer.seatsLeft < req.seats) throw new HttpError(409, 'This ride is full.');

        const left = offer.seatsLeft - req.seats;
        await tx.update(rides).set({ seatsLeft: left }).where(eq(rides.id, offer.id));
        await tx
          .update(rides)
          .set({ seatsLeft: 0, priceCents: offer.priceCents })
          .where(eq(rides.id, seek.id));
        await tx
          .update(rideRequests)
          .set({ status: 'accepted', priceCents: offer.priceCents })
          .where(eq(rideRequests.id, req.id));

        // The rider has a driver now, and a full car takes no more.
        await closeWaiting(tx, seek.id, req.id, 'found_ride');
        if (left < 1) await closeWaiting(tx, offer.id, req.id, 'ride_full');

        const sender = req.sentBy === 'driver' ? offer : seek;
        const name = await nameOf(tx, userId);
        await tell(
          tx,
          sender,
          'accepted',
          'Request accepted',
          (place) => `${name} accepted your request for your ride to ${place}.`,
          `accepted:${req.id}`,
        );
      });
    },

    async decline(userId: string, id: string): Promise<void> {
      await answer(userId, id, async ({ tx, req, offer, seek, role }) => {
        if (req.sentBy === role) {
          throw new HttpError(403, 'Only the person who received this request can answer it.');
        }
        if (req.status === 'declined' && !req.closeReason) return;
        if (req.status !== 'waiting') {
          throw new HttpError(409, 'This request is no longer waiting for an answer.');
        }
        await tx
          .update(rideRequests)
          .set({ status: 'declined' })
          .where(eq(rideRequests.id, req.id));
        const name = await nameOf(tx, userId);
        await tell(
          tx,
          req.sentBy === 'driver' ? offer : seek,
          'declined',
          'Request declined',
          (place) => `${name} declined your request for your ride to ${place}.`,
          `declined:${req.id}`,
        );
      });
    },

    async withdraw(userId: string, id: string): Promise<void> {
      await answer(userId, id, async ({ tx, req, offer, seek, role }) => {
        if (req.sentBy !== role) {
          throw new HttpError(403, 'Only the person who sent this request can take it back.');
        }
        if (req.status === 'withdrawn' && !req.closeReason) return;
        if (req.status !== 'waiting') {
          throw new HttpError(409, 'This request is no longer waiting for an answer.');
        }
        await tx
          .update(rideRequests)
          .set({ status: 'withdrawn' })
          .where(eq(rideRequests.id, req.id));
        const name = await nameOf(tx, userId);
        await tell(
          tx,
          req.sentBy === 'driver' ? seek : offer,
          'cancelled',
          'Request withdrawn',
          (place) => `${name} took back their request for your ride to ${place}.`,
          `withdrawn:${req.id}`,
        );
      });
    },

    /** Gives up an accepted seat (rider) or removes a rider (driver), until the ride leaves. */
    async cancel(userId: string, id: string): Promise<void> {
      await answer(userId, id, async ({ tx, req, offer, seek, role }) => {
        if (req.status === 'cancelled' && req.cancelledBy === role) return;
        if (req.status !== 'accepted') {
          throw new HttpError(409, 'There is no confirmed seat to cancel.');
        }
        if (offer.startedAt || seek.startedAt || offer.departAt.getTime() <= now().getTime()) {
          throw new HttpError(409, 'This ride has already left, so the seat cannot be cancelled.');
        }
        notBegun(offer, seek);
        await tx
          .update(rideRequests)
          .set({ status: 'cancelled', cancelledBy: role })
          .where(eq(rideRequests.id, req.id));
        await freeSeat(tx, req);
        const name = await nameOf(tx, userId);
        await tell(
          tx,
          role === 'driver' ? seek : offer,
          'cancelled',
          'Seat cancelled',
          (place) =>
            role === 'rider'
              ? `${name} gave up their seat on your ride to ${place}.`
              : `${name} cancelled your seat for your ride to ${place}.`,
          `cancelled:${req.id}`,
        );
      });
    },

    async list(userId: string, rideId: string): Promise<RideRequest[]> {
      const mine = await rideService.own(userId, rideId);
      return listFor(db, mine, now());
    },

    async people(userId: string, rideId: string): Promise<RidePerson[]> {
      const mine = await rideService.own(userId, rideId);
      return peopleFor(db, mine, now());
    },

    /** Blocking ends upcoming requests quietly: nobody is told that a block was the reason. */
    async blocked(tx: Orm, blockerId: string, blockedId: string): Promise<void> {
      const found = await tx.execute(sql`
        select rr.id, rr.offer_ride_id, rr.seek_ride_id, o.user_id as offer_user
        from ride_requests rr
        join rides o on o.id = rr.offer_ride_id
        join rides s on s.id = rr.seek_ride_id
        where rr.status in ('waiting', 'accepted')
          and o.status = 'upcoming' and s.status = 'upcoming'
          and o.started_at is null and s.started_at is null
          and ((o.user_id = ${blockerId}::uuid and s.user_id = ${blockedId}::uuid)
            or (o.user_id = ${blockedId}::uuid and s.user_id = ${blockerId}::uuid))`);
      const pairs = found.rows as {
        id: string;
        offer_ride_id: string;
        seek_ride_id: string;
        offer_user: string;
      }[];
      if (!pairs.length) return;
      const locked = await lockRides(
        tx,
        pairs.flatMap((p) => [p.offer_ride_id, p.seek_ride_id]),
      );
      for (const { id, offer_user: offerUser } of pairs) {
        const [req] = await tx.select().from(rideRequests).where(eq(rideRequests.id, id));
        if (!req || !ACTIVE.includes(req.status as 'waiting' | 'accepted')) continue;
        const role: Role = offerUser === blockerId ? 'driver' : 'rider';
        if (req.status === 'waiting') {
          await tx
            .update(rideRequests)
            .set({ status: 'expired' })
            .where(eq(rideRequests.id, req.id));
          continue;
        }
        await tx
          .update(rideRequests)
          .set({ status: 'cancelled', cancelledBy: role })
          .where(eq(rideRequests.id, req.id));
        await freeSeat(tx, req);
        const theirs = locked.get(role === 'driver' ? req.seekRideId : req.offerRideId);
        if (theirs) {
          const name = await nameOf(tx, blockerId);
          await tell(
            tx,
            theirs,
            'cancelled',
            'Seat cancelled',
            (place) =>
              role === 'driver'
                ? `${name} cancelled your seat for your ride to ${place}.`
                : `${name} gave up their seat on your ride to ${place}.`,
            `cancelled:${req.id}`,
          );
        }
      }
    },

    /** Before an account is deleted: nobody may be mid-ride, and everyone else is told. */
    async closeTravel(tx: Orm, userId: string): Promise<void> {
      const mine = await tx
        .select()
        .from(rides)
        .where(and(eq(rides.userId, userId), eq(rides.status, 'upcoming')));
      if (mine.some((r) => r.startedAt)) {
        throw new HttpError(
          409,
          'You are in the middle of a ride. Finish it before closing your account.',
        );
      }
      for (const ride of mine) await closeRide(tx, ride, false);
    },

    /** A vehicle with a confirmed rider on an upcoming ride cannot be removed. */
    async vehicleInUse(tx: Orm, userId: string, type: 'car' | 'bike'): Promise<boolean> {
      const result = await tx.execute(sql`
        select 1 from ride_requests rr join rides o on o.id = rr.offer_ride_id
        where rr.status = 'accepted' and o.user_id = ${userId}::uuid and o.pool_type = ${type}
          and o.status = 'upcoming' limit 1`);
      return result.rows.length > 0;
    },
  };
}

export type RequestService = ReturnType<typeof createRequestService>;
export type { StoredStop };
