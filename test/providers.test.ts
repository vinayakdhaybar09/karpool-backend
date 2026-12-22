import { describe, expect, it } from 'vitest';
import { readGeometry } from '../src/db/geography.ts';
import { createCache } from '../src/providers/cache.ts';
import { createOrsPlaces } from '../src/providers/places/ors.ts';
import { createOrsRouting } from '../src/providers/routing/ors.ts';

const from = { latitude: 37.3688, longitude: -122.0363 };
const to = { latitude: 37.4419, longitude: -122.143 };
const directions = {
  features: [
    {
      geometry: {
        coordinates: [
          [-122.0363, 37.3688],
          [-122.143, 37.4419],
        ],
      },
      properties: {
        summary: { distance: 15000.4, duration: 1200.6 },
        segments: [
          {
            steps: [
              { distance: 100, name: '-' },
              { distance: 900, name: 'Central Expy' },
              { distance: 500, name: 'Alma St' },
            ],
          },
        ],
      },
    },
  ],
};

/** Answers each call with the next status, and remembers what was asked. */
function fake(body: object, ...statuses: number[]) {
  const calls: { url: string; body: any; auth: string }[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
  const send = (async (url: string, init: RequestInit) => {
    calls.push({
      url,
      body: init.body ? JSON.parse(init.body as string) : undefined,
      auth: (init.headers as Record<string, string>).Authorization!,
    });
    const status = statuses[calls.length - 1] ?? 200;
    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;
  return { calls, options: { apiKey: 'test-key', baseUrl: 'https://maps.test', fetch: send } };
}

describe('OpenRouteService', () => {
  it('sends longitude first and names the route after its longest road', async () => {
    const { calls, options } = fake(directions);
    const [route] = await createOrsRouting(options).routes([from, to]);
    expect(calls[0]!.body.coordinates[0]).toEqual([-122.0363, 37.3688]);
    expect(calls[0]!.body.alternative_routes.target_count).toBe(3);
    expect(calls[0]!.auth).toBe('test-key');
    expect(route).toMatchObject({ distanceM: 15000, durationS: 1201, via: 'Central Expy' });
    expect(route!.path[0]).toEqual(from);
  });

  it('asks for one route when alternatives are refused', async () => {
    const { calls, options } = fake(directions, 400);
    await createOrsRouting(options).routes([from, to]);
    expect(calls).toHaveLength(2);
    expect(calls[1]!.body.alternative_routes).toBeUndefined();
  });

  it('asks for one route when alternatives are too slow', async () => {
    const asked: object[] = [];
    const send = (async (_url: string, init: RequestInit) => {
      asked.push(JSON.parse(init.body as string));
      if (asked.length === 1) throw new DOMException('timed out', 'TimeoutError');
      return new Response(JSON.stringify(directions));
    }) as typeof fetch;
    const routing = createOrsRouting({ apiKey: 'k', baseUrl: 'https://maps.test', fetch: send });
    expect(await routing.routes([from, to])).toHaveLength(1);
    expect(asked).toHaveLength(2);
    expect(asked[1]).not.toHaveProperty('alternative_routes');
  });

  it('says what to do when the service fails', async () => {
    const routes = (status: number) => createOrsRouting(fake({}, status, status).options);
    await expect(routes(429).routes([from, to])).rejects.toMatchObject({
      status: 429,
      message: 'Too many map searches. Try again in a minute.',
    });
    for (const status of [401, 403, 500]) {
      await expect(routes(status).routes([from, to])).rejects.toMatchObject({ status: 503 });
    }
    await expect(routes(404).routes([from, to])).rejects.toMatchObject({ status: 400 });
    const offline = createOrsRouting({
      apiKey: 'k',
      baseUrl: 'https://maps.test',
      fetch: (() => Promise.reject(new Error('offline'))) as typeof fetch,
    });
    await expect(offline.routes([from, to])).rejects.toMatchObject({ status: 503 });
  });

  it('searches places near a point in the US', async () => {
    const { calls, options } = fake({
      features: [
        {
          geometry: { coordinates: [-122.03, 37.37] },
          properties: { gid: 'g1', name: 'Station', label: 'Station, Sunnyvale, CA' },
        },
      ],
    });
    const places = await createOrsPlaces(options).search('station', from);
    const url = new URL(calls[0]!.url);
    expect(url.pathname).toBe('/pelias/v1/autocomplete');
    expect(url.searchParams.get('focus.point.lon')).toBe('-122.0363');
    expect(url.searchParams.get('boundary.country')).toBe('US');
    expect(places[0]).toEqual({
      id: 'g1',
      name: 'Station',
      address: 'Sunnyvale, CA',
      latitude: 37.37,
      longitude: -122.03,
    });
  });
});

describe('helpers', () => {
  it('forgets failures and old answers', async () => {
    let time = 0;
    let loads = 0;
    const cache = createCache<number>(1000, () => new Date(time));
    await expect(cache('a', () => Promise.reject(new Error('no')))).rejects.toThrow('no');
    const load = async () => (loads += 1);
    expect(await cache('a', load)).toBe(1);
    expect(await cache('a', load)).toBe(1);
    time = 1001;
    expect(await cache('a', load)).toBe(2);
  });

  it('reads a point as PostGIS returns it', () => {
    // SELECT ST_GeogFromText('POINT(-122 37)')
    expect(readGeometry('0101000020E61000000000000000805EC00000000000804240')).toEqual([
      { longitude: -122, latitude: 37 },
    ]);
  });
});
