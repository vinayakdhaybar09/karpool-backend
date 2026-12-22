import { and, eq, gt, lt } from 'drizzle-orm';
import type { Orm } from '../../db/client.ts';
import { routeOptions, type StoredPlace } from '../../db/schema.ts';
import type { Point } from '../../lib/geo.ts';
import type { RateLimiter } from '../../http/rate-limit.ts';
import { createCache } from '../../providers/cache.ts';
import { OrsError } from '../../providers/ors.ts';
import { pinnedPlace, type PlacesProvider } from '../../providers/places/index.ts';
import type { Route, RoutingProvider } from '../../providers/routing/index.ts';
import type { CommuteService } from '../commutes/service.ts';
import { latestRidePlaces } from '../rides/repository.ts';

const HOUR = 3_600_000;
/** How long a ride form may stay open before the route must be chosen again. */
const TOKEN_HOURS = 24;
const RECENT = 6;
export const placeLimits = { perMinute: 40 };

export interface PlacesDependencies {
  db: Orm;
  routing: RoutingProvider;
  places: PlacesProvider;
  commutes: CommuteService;
  limiter: RateLimiter;
  now: () => Date;
}

/** About a meter: closer points are the same search. */
const key = (points: Point[]) =>
  points.map((p) => `${p.latitude.toFixed(5)},${p.longitude.toFixed(5)}`).join(';');

export function createPlacesService(deps: PlacesDependencies) {
  const { db, routing, places, commutes, limiter, now } = deps;
  const routeCache = createCache<Route[]>(HOUR, now);
  const searchCache = createCache<StoredPlace[]>(HOUR, now);
  const count = (userId: string, what: string) =>
    limiter.take(`${what}:${userId}`, { max: placeLimits.perMinute, windowMs: 60_000 });

  return {
    async search(userId: string, text: string, near?: Point) {
      if (text.length < 2) return [];
      // Two decimals is about a kilometer, enough to order results by closeness.
      const area = near ? `${near.latitude.toFixed(2)},${near.longitude.toFixed(2)}` : '';
      return searchCache(`${text.toLowerCase()}|${area}`, async () => {
        await count(userId, 'search');
        return places.search(text, near);
      });
    },

    async reverse(userId: string, point: Point) {
      await count(userId, 'reverse');
      try {
        return pinnedPlace(point, await places.reverse(point));
      } catch (error) {
        // A plain pin is better than no place at all.
        if (error instanceof OrsError) return pinnedPlace(point);
        throw error;
      }
    },

    async routes(userId: string, stops: Point[]) {
      const found = await routeCache(key(stops), async () => {
        await count(userId, 'routes');
        return routing.routes(stops);
      });
      await db
        .delete(routeOptions)
        .where(and(eq(routeOptions.userId, userId), lt(routeOptions.expiresAt, now())));
      const saved = await db
        .insert(routeOptions)
        .values(
          found.slice(0, 3).map((route) => ({
            userId,
            stops: stops.map(({ latitude, longitude }) => ({ latitude, longitude })),
            line: route.path,
            distanceM: route.distanceM,
            durationS: route.durationS,
            via: route.via,
            roads: route.roads,
            expiresAt: new Date(now().getTime() + TOKEN_HOURS * HOUR),
          })),
        )
        .returning({ id: routeOptions.id });
      // Ids stay "0", "1", "2": the app's map does arithmetic on them.
      return saved.map(({ id: routeToken }, i) => {
        const { distanceM, durationS, via, path, sample } = found[i]!;
        return { id: String(i), distanceM, durationS, via, path, routeToken, sample };
      });
    },

    /** A route the server offered this person, if it is still valid. */
    async routeFor(userId: string, token: string) {
      const [row] = await db
        .select()
        .from(routeOptions)
        .where(
          and(
            eq(routeOptions.id, token),
            eq(routeOptions.userId, userId),
            gt(routeOptions.expiresAt, now()),
          ),
        );
      return row;
    },

    async saved(userId: string): Promise<StoredPlace[]> {
      const commute = await commutes.find(userId);
      return commute ? [commute.home, commute.office] : [];
    },

    /** Starts and ends of your latest rides, without home and office. */
    async recent(userId: string): Promise<StoredPlace[]> {
      const latest = await latestRidePlaces(db, userId);
      const skip = new Set((await this.saved(userId)).map((p) => key([p])));
      const out = new Map<string, StoredPlace>();
      for (const place of latest) {
        if (!skip.has(key([place]))) out.set(key([place]), out.get(key([place])) ?? place);
      }
      return [...out.values()].slice(0, RECENT);
    },
  };
}

export type PlacesService = ReturnType<typeof createPlacesService>;
