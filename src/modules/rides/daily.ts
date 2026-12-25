import { and, eq, gt, gte, inArray, isNotNull, isNull, lt, sql } from 'drizzle-orm';
import type { Orm } from '../../db/client.ts';
import {
  commuteRoutes,
  commutes,
  rides,
  users as userTable,
  type StoredPlace,
} from '../../db/schema.ts';
import { trimPath, type Point } from '../../lib/geo.ts';
import { addDays, localDate, weekdayOf, zonedTime } from '../../lib/zoned.ts';
import type { RoutingProvider } from '../../providers/routing/index.ts';
import type { WorkEmailService } from '../companies/service.ts';
import type { PrimeService } from '../prime/service.ts';
import type { UserService } from '../users/service.ts';
import { suggestPrice } from './pricing.ts';
import type { RideHooks } from './service.ts';

/** Daily rides are posted this many days ahead, counting today. */
export const DAILY_DAYS = 7;
/** One person cannot be on two trips this close together. */
const OVERLAP_MS = 30 * 60_000;
const MAX_SEATS = { car: 4, bike: 1 };

type Leg = 'morning' | 'evening';

export interface DailyDependencies {
  db: Orm;
  routing: RoutingProvider;
  prime: Pick<PrimeService, 'access'>;
  users: Pick<UserService, 'hasVehicle'>;
  workEmail: Pick<WorkEmailService, 'hasWorkEmail'>;
  hooks: Pick<RideHooks, 'affected'>;
  now: () => Date;
}

interface Road {
  line: Point[];
  distanceM: number;
  durationS: number;
  via: string;
  roads: { name: string; distanceM: number }[];
}

/** What one daily ride should be, before it is saved. */
interface Wanted {
  date: string;
  leg: Leg;
  departAt: Date;
  from: StoredPlace;
  to: StoredPlace;
}

const round = (n: number) => n.toFixed(5);
const roadKey = (from: Point, to: Point) =>
  `${round(from.latitude)},${round(from.longitude)}>${round(to.latitude)},${round(to.longitude)}`;
/** Saved coordinates and the ones sent back may differ by rounding. */
const samePlace = (a: Point, b: Point) => roadKey(a, a) === roadKey(b, b);

const stored = ({ id, name, address, latitude, longitude }: StoredPlace): StoredPlace => ({
  id,
  name,
  address,
  latitude,
  longitude,
});

/**
 * Posts and keeps each person's daily rides: for riders and drivers, on the chosen days, for the
 * next 7 days, in the commute's own time zone. Safe to run twice: it only adds what is missing
 * and removes what no longer fits, and never touches a ride the person edited, cancelled,
 * started, or that someone has asked about.
 */
export function createDailyRides(deps: DailyDependencies) {
  const { db, routing, prime, users, workEmail, hooks, now } = deps;

  /**
   * The road for one direction, fetched once and reused. A failing map service gives `undefined`:
   * the ride is tried again later, and a line is never made up.
   */
  async function roadFor(
    userId: string,
    leg: Leg,
    from: Point,
    to: Point,
  ): Promise<Road | undefined> {
    const key = roadKey(from, to);
    const [cached] = await db
      .select()
      .from(commuteRoutes)
      .where(and(eq(commuteRoutes.userId, userId), eq(commuteRoutes.leg, leg)));
    if (cached && cached.key === key) return cached;
    let found;
    try {
      [found] = await routing.routes([from, to]);
    } catch {
      return undefined;
    }
    // A stand-in line that does not follow roads is fine in development but never a real route.
    if (!found || found.path.length < 2) return undefined;
    const row = {
      userId,
      leg,
      key,
      line: found.path,
      distanceM: found.distanceM,
      durationS: found.durationS,
      via: found.via,
      roads: found.roads,
    };
    await db
      .insert(commuteRoutes)
      .values({ ...row, createdAt: now() })
      .onConflictDoUpdate({
        target: [commuteRoutes.userId, commuteRoutes.leg],
        set: { ...row, createdAt: now() },
      });
    return row;
  }

  /** What this person may post, or nothing when anything is missing. */
  async function eligibility(userId: string, role: 'driver' | 'rider' | null) {
    if (!role || !(await prime.access(userId)).allowed) return undefined;
    if (role === 'rider') return { kind: 'request' as const, poolType: 'car' as const };
    if (await users.hasVehicle(userId, 'car'))
      return { kind: 'offer' as const, poolType: 'car' as const };
    if ((await users.hasVehicle(userId, 'bike')) && (await workEmail.hasWorkEmail(userId))) {
      return { kind: 'offer' as const, poolType: 'bike' as const };
    }
    return undefined;
  }

  /** The days to post, as calendar dates in the commute's own zone. */
  function wanted(commute: typeof commutes.$inferSelect): Wanted[] {
    const at = now();
    const today = localDate(commute.timeZone, at).date;
    const legs = [
      {
        leg: 'morning' as const,
        on: commute.morningOn,
        time: commute.leaveHome,
        from: commute.home,
        to: commute.office,
      },
      {
        leg: 'evening' as const,
        on: commute.eveningOn,
        time: commute.leaveOffice,
        from: commute.office,
        to: commute.home,
      },
    ].filter((l) => l.on);
    const out: Wanted[] = [];
    for (let ahead = 0; ahead < DAILY_DAYS; ahead += 1) {
      const date = addDays(today, ahead);
      if (!commute.days.includes(weekdayOf(date))) continue;
      for (const l of legs) {
        const departAt = zonedTime(commute.timeZone, date, l.time);
        if (departAt.getTime() <= at.getTime()) continue;
        out.push({ date, leg: l.leg, departAt, from: l.from, to: l.to });
      }
    }
    return out;
  }

  return {
    /**
     * Brings one person's daily rides up to date. Used right after the commute, role, vehicle,
     * work email or Prime changes, and by the hourly job.
     */
    async sync(userId: string): Promise<{ added: number; removed: number }> {
      const [user] = await db
        .select({ role: userTable.commuteRole, firstName: userTable.firstName })
        .from(userTable)
        .where(and(eq(userTable.id, userId), isNull(userTable.deletedAt)));
      const [commute] = await db.select().from(commutes).where(eq(commutes.userId, userId));
      // The app reads a missing role or name as "onboarding is not finished".
      const mayPost =
        user && user.role && user.firstName && commute
          ? await eligibility(userId, user.role)
          : undefined;
      const plan = mayPost && commute ? wanted(commute) : [];

      // Fetch roads before the transaction: a slow map service must not hold locks.
      const roads = new Map<Leg, Road | undefined>();
      if (mayPost && commute) {
        for (const leg of new Set(plan.map((p) => p.leg))) {
          const entry = plan.find((p) => p.leg === leg)!;
          roads.set(leg, await roadFor(userId, leg, entry.from, entry.to));
        }
      }

      const at = now();
      return db.transaction(async (tx) => {
        // One change at a time for a person, so a save and the hourly job cannot post twice.
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${userId}))`);
        const today = commute ? localDate(commute.timeZone, at).date : undefined;
        const existing = await tx
          .select()
          .from(rides)
          .where(
            and(
              eq(rides.userId, userId),
              isNotNull(rides.commuteDate),
              inArray(rides.status, ['upcoming', 'cancelled']),
              today ? gte(rides.commuteDate, addDays(today, -1)) : undefined,
            ),
          );

        let removed = 0;
        const taken = new Set(existing.map((r) => `${r.commuteDate}/${r.commuteLeg}`));
        const terms = (leg: Leg) => {
          const road = roads.get(leg);
          if (!mayPost || !commute || !road) return undefined;
          const seats =
            mayPost.kind === 'request'
              ? 1
              : Math.min(commute.seats ?? 3, MAX_SEATS[mayPost.poolType]);
          if (mayPost.kind === 'request') return { seats, priceCents: null, road };
          const { min, max, suggested } = suggestPrice(road.distanceM, seats);
          const priceCents = Math.min(max, Math.max(min, commute.priceCents ?? suggested));
          return { seats, priceCents, road };
        };

        for (const ride of existing) {
          // Cancelled, edited and started rides stay as they are, and keep their day.
          if (ride.status !== 'upcoming' || ride.edited || ride.startedAt) continue;
          // A ride that has already left is closed by the closing job, not here.
          if (ride.departAt.getTime() <= at.getTime()) continue;
          const slot = plan.find((p) => p.date === ride.commuteDate && p.leg === ride.commuteLeg);
          const want = slot && terms(slot.leg);
          const same =
            slot &&
            mayPost &&
            ride.kind === mayPost.kind &&
            ride.poolType === mayPost.poolType &&
            ride.departAt.getTime() === slot.departAt.getTime() &&
            samePlace(ride.fromPlace, slot.from) &&
            samePlace(ride.toPlace, slot.to) &&
            // Without a road we cannot judge the price or seats, so the ride stays as it is.
            (!want || (ride.seats === want.seats && ride.priceCents === want.priceCents));
          if (same) continue;
          // Someone has asked about it, or is confirmed on it.
          if ((await hooks.affected(ride.id)) > 0) continue;
          await tx.delete(rides).where(eq(rides.id, ride.id));
          taken.delete(`${ride.commuteDate}/${ride.commuteLeg}`);
          removed += 1;
        }

        let added = 0;
        if (mayPost && commute) {
          for (const slot of plan) {
            if (taken.has(`${slot.date}/${slot.leg}`)) continue;
            const want = terms(slot.leg);
            if (!want) continue;
            if (await clashes(tx, userId, slot.departAt)) continue;
            const { road } = want;
            const line = road.line;
            const [row] = await tx
              .insert(rides)
              .values({
                userId,
                kind: mayPost.kind,
                poolType: mayPost.poolType,
                fromPlace: stored(slot.from),
                toPlace: stored(slot.to),
                fromPoint: slot.from,
                toPoint: slot.to,
                viaPoints: [],
                line,
                openLine: trimPath(line),
                distanceM: road.distanceM,
                durationS: road.durationS,
                via: road.via,
                roads: road.roads,
                departAt: slot.departAt,
                seats: want.seats,
                seatsLeft: want.seats,
                priceCents: want.priceCents,
                commuteDate: slot.date,
                commuteLeg: slot.leg,
                createdAt: at,
              })
              .onConflictDoNothing()
              .returning({ id: rides.id });
            if (row) added += 1;
          }
        }
        return { added, removed };
      });
    },

    /** The hourly job: everyone with a commute, and anyone still holding daily rides without one. */
    async syncEveryone(): Promise<{ people: number; added: number; removed: number }> {
      const found = await db.execute(sql`
        select user_id from commutes
        union
        select user_id from rides where commute_date is not null and status = 'upcoming'`);
      let added = 0;
      let removed = 0;
      const people = (found.rows as { user_id: string }[]).map((r) => r.user_id);
      for (const userId of people) {
        try {
          const result = await this.sync(userId);
          added += result.added;
          removed += result.removed;
        } catch {
          // One person's problem must not stop everyone else's rides. They are tried again next hour.
        }
      }
      return { people: people.length, added, removed };
    },
  };
}

/** A ride within 30 minutes of this time, whether daily or posted by hand. */
async function clashes(tx: Orm, userId: string, departAt: Date): Promise<boolean> {
  const [clash] = await tx
    .select({ id: rides.id })
    .from(rides)
    .where(
      and(
        eq(rides.userId, userId),
        eq(rides.status, 'upcoming'),
        gt(rides.departAt, new Date(departAt.getTime() - OVERLAP_MS)),
        lt(rides.departAt, new Date(departAt.getTime() + OVERLAP_MS)),
      ),
    )
    .limit(1);
  return !!clash;
}

export type DailyRides = ReturnType<typeof createDailyRides>;
