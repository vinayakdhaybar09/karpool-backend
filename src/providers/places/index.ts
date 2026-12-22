import type { StoredPlace } from '../../db/schema.ts';
import type { Point } from '../../lib/geo.ts';

export interface PlacesProvider {
  search(text: string, near?: Point): Promise<StoredPlace[]>;
  /** What is at a point, or nothing. */
  reverse(point: Point): Promise<{ name?: string; label?: string } | undefined>;
}

/** The place at a point on the map. Falls back to the coordinates where nothing is known. */
export function pinnedPlace(point: Point, found?: { name?: string; label?: string }): StoredPlace {
  const { latitude, longitude } = point;
  const label = found?.label ?? '';
  const name = found?.name || label.split(', ')[0] || 'Pinned location';
  return {
    id: `pin-${latitude.toFixed(5)},${longitude.toFixed(5)}`,
    name,
    address: label.startsWith(`${name}, `)
      ? label.slice(name.length + 2)
      : label || `${latitude.toFixed(4)}, ${longitude.toFixed(4)}`,
    latitude,
    longitude,
  };
}
