import { distanceM, pathLengthM, type Point } from '../../lib/geo.ts';
import sample from './sample-roads.json' with { type: 'json' };
import type { Route, RoutingProvider } from './index.ts';

/** A bendy path between the stops. Not real roads: this is what runs without a map key. */
function bend(stops: Point[], sideways: number): Point[] {
  const out: Point[] = [];
  stops.slice(1).forEach((end, i) => {
    const start = stops[i]!;
    out.push(start);
    [0.25, 0.5, 0.75].forEach((t, k) => {
      const offset = sideways * Math.sin(Math.PI * t) * (k % 2 === 0 ? 1 : -0.4);
      out.push({
        latitude: start.latitude + (end.latitude - start.latitude) * t + offset,
        longitude: start.longitude + (end.longitude - start.longitude) * t - offset * 0.5,
      });
    });
  });
  out.push(stops.at(-1)!);
  return out;
}

const roadNames = ['Central Expy', 'El Camino Real', 'US-101 N'];

const saved = [sample.homeToOffice, sample.officeToHome].map((line) =>
  line.map(([latitude, longitude]) => ({ latitude: latitude!, longitude: longitude! })),
);

/** The app's saved road line, when the trip is one of its sample trips. */
const savedRoad = (from: Point, to: Point) =>
  saved.find((path) => distanceM(path[0]!, from) < 100 && distanceM(path.at(-1)!, to) < 100);

export function createLocalRouting(): RoutingProvider {
  return {
    async routes(stops) {
      const [from, to] = [stops[0]!, stops.at(-1)!];
      const road = stops.length === 2 ? savedRoad(from, to) : undefined;
      const shapes = road
        ? [road]
        : // Alternatives only for a plain start and end, as with OpenRouteService.
          (stops.length === 2 ? [0, 0.012, -0.015] : [0]).map((s) => bend(stops, s));
      return shapes.map((path, i): Route => {
        const length = Math.round(pathLengthM(path) * (road ? 1 : 1.15));
        const via = roadNames[i]!;
        return {
          distanceM: length,
          // About 17 mph in traffic, a little slower for the longer alternatives.
          durationS: Math.round((length / 7.5) * (1 + i * 0.12)),
          via,
          roads: [{ name: via, distanceM: length }],
          path,
          sample: !road,
        };
      });
    },
  };
}
