/** Ported from the app's src/lib/geo.ts, so both draw and measure the same way. */
export type Point = { latitude: number; longitude: number };

/** Great-circle distance in meters. */
export function distanceM(a: Point, b: Point): number {
  const rad = Math.PI / 180;
  const dLat = (b.latitude - a.latitude) * rad;
  const dLng = (b.longitude - a.longitude) * rad;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.latitude * rad) * Math.cos(b.latitude * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.sqrt(h));
}

export function pathLengthM(path: Point[]): number {
  return path.slice(1).reduce((sum, p, i) => sum + distanceM(path[i]!, p), 0);
}

/** The point `meters` along a path, clamped to its ends. */
export function pointAlong(path: Point[], meters: number): Point {
  let left = Math.max(0, meters);
  for (let i = 1; i < path.length; i += 1) {
    const a = path[i - 1]!;
    const b = path[i]!;
    const segment = distanceM(a, b);
    if (left <= segment && segment > 0) {
      const t = left / segment;
      return {
        latitude: a.latitude + (b.latitude - a.latitude) * t,
        longitude: a.longitude + (b.longitude - a.longitude) * t,
      };
    }
    left -= segment;
  }
  return path.at(-1)!;
}

export const HIDDEN_END_METERS = 500;

/**
 * A path with its ends cut off, so it no longer shows where a trip starts and ends.
 * A short path keeps its middle 40%.
 */
export function trimPath(path: Point[], meters = HIDDEN_END_METERS): Point[] {
  const length = pathLengthM(path);
  const cut = Math.min(meters, length * 0.3);
  let walked = 0;
  const middle = path.filter((p, i) => {
    if (i) walked += distanceM(path[i - 1]!, p);
    return walked > cut && walked < length - cut;
  });
  return [pointAlong(path, cut), ...middle, pointAlong(path, length - cut)];
}
