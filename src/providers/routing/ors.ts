import type { Point } from '../../lib/geo.ts';
import { createOrsClient, OrsError, type OrsOptions } from '../ors.ts';
import { mainRoad, type Route, type RoutingProvider } from './index.ts';

type DirectionsResponse = {
  features: {
    geometry: { coordinates: [number, number][] };
    properties: {
      summary: { distance: number; duration: number };
      segments?: { steps?: { distance: number; name: string }[] }[];
    };
  }[];
};

/** The app waits 20 s in all, so a slow search for alternatives must leave time for the fallback. */
const ALTERNATIVES_TIMEOUT_MS = 6_000;

/** Ported from the app's services/maps/ors.ts. */
export function createOrsRouting(options: OrsOptions): RoutingProvider {
  const call = createOrsClient(options);

  async function directions(body: object, timeoutMs?: number): Promise<Route[]> {
    const result = await call<DirectionsResponse>(
      '/openrouteservice/v2/directions/driving-car/geojson',
      { method: 'POST', body: JSON.stringify(body) },
      timeoutMs,
    );
    return result.features.map((feature) => {
      const roads = (feature.properties.segments ?? [])
        .flatMap((s) => s.steps ?? [])
        .map((step) => ({
          name: step.name === '-' ? '' : step.name,
          distanceM: Math.round(step.distance),
        }));
      return {
        distanceM: Math.round(feature.properties.summary.distance),
        durationS: Math.round(feature.properties.summary.duration),
        via: mainRoad(roads),
        roads,
        path: feature.geometry.coordinates.map(([longitude, latitude]) => ({
          latitude,
          longitude,
        })),
      };
    });
  }

  return {
    async routes(stops: Point[]) {
      const coordinates = stops.map((p) => [p.longitude, p.latitude]);
      // Alternatives need a plain start and end and a shorter trip. Otherwise one best route.
      if (stops.length === 2) {
        try {
          return await directions(
            {
              coordinates,
              alternative_routes: { target_count: 3, share_factor: 0.6, weight_factor: 1.4 },
            },
            ALTERNATIVES_TIMEOUT_MS,
          );
        } catch (error) {
          // Alternatives can be slow on a longer trip: one good route is better than none.
          const slow = error instanceof OrsError && error.timedOut;
          if (!(error instanceof OrsError) || (error.upstream !== 400 && !slow)) throw error;
        }
      }
      return directions({ coordinates });
    },
  };
}
