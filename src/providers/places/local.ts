import type { StoredPlace } from '../../db/schema.ts';
import type { PlacesProvider } from './index.ts';

const place = (
  id: string,
  name: string,
  address: string,
  latitude: number,
  longitude: number,
): StoredPlace => ({ id, name, address, latitude, longitude });

/** The app's sample Bay Area places. */
const PLACES = [
  place('p-home', 'Maple Court Apartments', 'Sunnyvale, CA', 37.3688, -122.0363),
  place('p-office', 'Example Technologies', 'University Ave, Palo Alto, CA', 37.4419, -122.143),
  place('p3', 'Sunnyvale Caltrain', 'Evelyn Ave, Sunnyvale, CA', 37.3784, -122.0308),
  place('p4', 'Mountain View Caltrain', 'Castro St, Mountain View, CA', 37.3947, -122.076),
  place('p5', 'Stanford Research Park', 'Palo Alto, CA', 37.4085, -122.15),
  place('p6', 'Santa Clara Convention Center', 'Santa Clara, CA', 37.4043, -121.975),
  place('p7', 'El Camino Real', 'Mountain View, CA', 37.387, -122.083),
];

export function createLocalPlaces(): PlacesProvider {
  return {
    async search(text) {
      const wanted = text.toLowerCase();
      return PLACES.filter((p) => `${p.name} ${p.address}`.toLowerCase().includes(wanted));
    },
    reverse: async () => undefined,
  };
}
