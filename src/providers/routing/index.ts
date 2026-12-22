import type { RoadStep } from '../../db/schema.ts';
import type { Point } from '../../lib/geo.ts';

export interface Route {
  distanceM: number;
  durationS: number;
  /** The road the route mostly follows. */
  via: string;
  /** Road names in order, so pickup points can be named without another call. */
  roads: RoadStep[];
  path: Point[];
  /** True for a stand-in line that does not follow roads. */
  sample?: boolean;
}

export interface RoutingProvider {
  /** Up to three ways through the stops, the best first. */
  routes(stops: Point[]): Promise<Route[]>;
}

/** The road that covers the most distance, which is how the app names a route. */
export function mainRoad(roads: RoadStep[]): string {
  const byName = new Map<string, number>();
  for (const { name, distanceM } of roads) {
    if (name && name !== '-') byName.set(name, (byName.get(name) ?? 0) + distanceM);
  }
  return [...byName.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '';
}
