import type { Point } from '../../lib/geo.ts';
import { createOrsClient, type OrsOptions } from '../ors.ts';
import type { PlacesProvider } from './index.ts';

type GeocodeResponse = {
  features: {
    geometry: { coordinates: [number, number] };
    properties: { id?: string; gid?: string; name: string; label?: string };
  }[];
};

export function createOrsPlaces(options: OrsOptions): PlacesProvider {
  const call = createOrsClient(options);
  const get = (path: string, params: Record<string, string>) =>
    // The geocoder takes the key in the address, as the app did. Never log this address.
    call<GeocodeResponse>(`${path}?${new URLSearchParams({ api_key: options.apiKey, ...params })}`);

  return {
    async search(text, near?: Point) {
      const result = await get('/pelias/v1/autocomplete', {
        text,
        size: '6',
        'boundary.country': 'US',
        ...(near && {
          'focus.point.lat': String(near.latitude),
          'focus.point.lon': String(near.longitude),
        }),
      });
      return result.features.map((feature, i) => {
        const { name, label = name } = feature.properties;
        const [longitude, latitude] = feature.geometry.coordinates;
        return {
          id: feature.properties.gid ?? feature.properties.id ?? `ors-${i}`,
          name,
          // The label starts with the name, which the app shows above it.
          address: label.startsWith(`${name}, `) ? label.slice(name.length + 2) : label,
          latitude,
          longitude,
        };
      });
    },
    async reverse({ latitude, longitude }) {
      const result = await get('/pelias/v1/reverse', {
        'point.lat': String(latitude),
        'point.lon': String(longitude),
        size: '1',
        'boundary.country': 'US',
      });
      return result.features[0]?.properties;
    },
  };
}
