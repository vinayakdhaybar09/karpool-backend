import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { blocks, companies, reports, rides, users, workEmails } from '../src/db/schema.ts';
import { distanceM, pathLengthM, type Point } from '../src/lib/geo.ts';
import { createPrimeService } from '../src/modules/prime/service.ts';
import type { RoutingProvider } from '../src/providers/routing/index.ts';
import { emptyTables, serve, testConfig, testDatabase } from './helpers.ts';

// Each person signs in and posts over the network to Neon, so a test with several people takes a while.
vi.setConfig({ testTimeout: 180_000 });

const { orm: db } = testDatabase();
const CODE = '4321';
const START = Date.parse('2026-12-22T12:00:00Z');
const now = () => new Date(START);
/** The driver leaves two hours from "now". Everything else is told relative to it. */
const DRIVER_AT = 120;
const later = (minutes: number) => new Date(START + minutes * 60_000).toISOString();

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** Roads for these tests are straight lines through the stops, driven at 10 m/s. */
const straight: RoutingProvider = {
  async routes(stops) {
    const path: Point[] = [];
    stops.slice(1).forEach((end, i) => {
      const start = stops[i]!;
      const steps = Math.max(1, Math.ceil(distanceM(start, end) / 200));
      for (let k = 0; k < steps; k += 1) {
        path.push({
          latitude: start.latitude + ((end.latitude - start.latitude) * k) / steps,
          longitude: start.longitude + ((end.longitude - start.longitude) * k) / steps,
        });
      }
    });
    path.push(stops.at(-1)!);
    const length = Math.round(pathLengthM(path));
    return [
      {
        distanceM: length,
        durationS: Math.round(length / 10),
        via: 'First St',
        roads: [
          { name: 'First St', distanceM: length / 2 },
          { name: 'Second St', distanceM: length / 2 },
        ],
        path,
      },
    ];
  },
};

let api: Awaited<ReturnType<typeof serve>>;
beforeAll(async () => {
  api = await serve({ now, routing: straight, config: { ...testConfig, DEV_OTP_CODE: CODE } });
});
beforeEach(async () => {
  await emptyTables(db);
});
afterAll(async () => {
  await api.close();
  await testDatabase().close();
});

async function call(method: string, path: string, body?: object, token?: string) {
  const res = await api.request(path, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: (await res.json()) as any }; // eslint-disable-line @typescript-eslint/no-explicit-any
}

// A north-south road along one meridian, so distances are easy to read.
const KM_LAT = 1 / 111.19;
const KM_LON = 1 / (111.19 * Math.cos((37.4 * Math.PI) / 180));
/** A place `km` north of the road's start and `east` km to the east of it. */
const at = (km: number, east = 0) => ({
  id: `at-${km}-${east}`,
  name: `Place ${km} ${east}`,
  address: 'Sunnyvale, CA',
  latitude: 37.3 + km * KM_LAT,
  longitude: -122 + east * KM_LON,
});

let phones = 0;
async function signIn(first = 'Priya', last = 'Shah') {
  const phone = `+141555503${String(10 + (phones++ % 80)).padStart(2, '0')}`;
  await call('POST', '/auth/otp/send', { phone });
  const { body } = await call('POST', '/auth/otp/verify', { phone, code: CODE });
  const token = body.token as string;
  await db.update(users).set({ firstName: first, lastName: last }).where(eq(users.phone, phone));
  const [user] = await db.select().from(users).where(eq(users.phone, phone));
  const as = (method: string, path: string, data?: object) => call(method, path, data, token);
  return {
    id: user!.id,
    as,
    workEmail: async () => {
      const [company] = await db.insert(companies).values({ name: 'Example Corp' }).returning();
      await db.insert(workEmails).values({
        userId: user!.id,
        email: `person${phones}@example.com`,
        companyId: company!.id,
        verifiedAt: now(),
      });
    },
  };
}
type Person = Awaited<ReturnType<typeof signIn>>;

const vehicle = { model: 'Honda Civic', plate: '7ABC123', state: 'CA', fuel: 'gas', color: 'blue' };

async function driver(first = 'Dana', last = 'Driver') {
  const person = await signIn(first, last);
  await createPrimeService(db, now).grant(person.id, 'prime-4', 'support');
  await person.as('PATCH', '/users/me/details', { vehicles: { car: vehicle, bike: null } });
  return person;
}
async function rider(first = 'Rita', last = 'Rider') {
  const person = await signIn(first, last);
  await createPrimeService(db, now).grant(person.id, 'prime-4', 'support');
  return person;
}

interface Trip {
  kind: 'offer' | 'request';
  from: ReturnType<typeof at>;
  to: ReturnType<typeof at>;
  via?: ReturnType<typeof at>[];
  minutes?: number;
  seats?: number;
  poolType?: 'car' | 'bike';
}

/** Posts a ride the way the app does: ask for the route, then post with its token. */
async function post(person: Person, trip: Trip) {
  const { from, to, via = [] } = trip;
  const { body: routes } = await person.as('POST', '/routes', { from, to, via });
  const res = await person.as('POST', '/rides', {
    kind: trip.kind,
    poolType: trip.poolType ?? 'car',
    from,
    to,
    viaPoints: via,
    via: routes[0].via,
    route: routes[0].path,
    routeToken: routes[0].routeToken,
    departAt: later(trip.minutes ?? DRIVER_AT),
    seats: trip.seats ?? (trip.kind === 'offer' ? 3 : 1),
  });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body as Json;
}

const offerTrip = (change: Partial<Trip> = {}): Trip => ({
  kind: 'offer',
  from: at(0),
  to: at(22),
  ...change,
});
/** A rider who gets in 5 km along the road, 1 km to its east, and out 15 km along. */
const requestTrip = (change: Partial<Trip> = {}): Trip => ({
  kind: 'request',
  from: at(5, 1),
  to: at(15, 1),
  minutes: DRIVER_AT + 10,
  ...change,
});

const matches = async (person: Person, ride: Json, query = '') =>
  (await person.as('GET', `/rides/${ride.id}/matches${query}`)).body as Json[];

describe('who matches', () => {
  it('shows each side the other, and keeps a rider’s trip from the driver', async () => {
    const dana = await driver();
    const rita = await rider('Rita', 'Rider');
    const offer = await post(dana, offerTrip({ seats: 3 }));
    const request = await post(rita, requestTrip());

    // The driver sees where to pick up and drop, never the rider's own start, end or line.
    const forDriver = await matches(dana, offer);
    expect(forDriver).toHaveLength(1);
    const [seen] = forDriver as [Json];
    expect(seen).toMatchObject({
      id: request.id,
      personId: rita.id,
      name: 'Rita R.',
      seats: 1,
      reviews: 0,
      workEmailVerified: false,
    });
    expect(Object.keys(seen)).not.toEqual(expect.arrayContaining(['from']));
    expect(seen.from).toBeUndefined();
    expect(seen.to).toBeUndefined();
    expect(seen.route).toBeUndefined();
    expect(seen.pickup.name).toBe('First St');
    expect(seen.drop.name).toBe('Second St');
    // The point on the road nearest the rider, 5 km and 15 km along it.
    expect(distanceM(seen.pickup, at(5))).toBeLessThan(60);
    expect(distanceM(seen.drop, at(15))).toBeLessThan(60);
    // From the driver's own start and end.
    expect(seen.pickup.distanceM).toBeGreaterThan(4900);
    expect(seen.pickup.distanceM).toBeLessThan(5100);
    expect(seen.drop.distanceM).toBeGreaterThan(6900);
    expect(seen.drop.distanceM).toBeLessThan(7100);
    expect(seen.pickup.alongM).toBeLessThan(seen.drop.alongM);
    expect(Date.parse(seen.pickup.at)).toBeLessThan(Date.parse(seen.drop.at));
    // 5 km at 10 m/s after leaving.
    expect(Date.parse(seen.pickup.at) - Date.parse(offer.departAt)).toBeGreaterThan(450_000);
    expect(Date.parse(seen.pickup.at) - Date.parse(offer.departAt)).toBeLessThan(550_000);
    expect(JSON.stringify(forDriver)).not.toContain('Place 5 1');

    // The rider sees the driver's trip, but only the open line and areas at its ends.
    const forRider = await matches(rita, request);
    expect(forRider).toHaveLength(1);
    const [driverSeen] = forRider as [Json];
    expect(driverSeen).toMatchObject({
      id: offer.id,
      personId: dana.id,
      name: 'Dana D.',
      seats: 3,
      pricePerSeat: offer.pricePerSeat,
    });
    expect(driverSeen.from).toMatchObject({ name: '', area: true });
    expect(driverSeen.to).toMatchObject({ name: '', area: true });
    expect(driverSeen.route.length).toBeGreaterThan(50);
    // From the rider's own start and end, which are 1 km off the road.
    expect(driverSeen.pickup.distanceM).toBeGreaterThan(950);
    expect(driverSeen.pickup.distanceM).toBeLessThan(1050);
  });

  it('needs the right direction', async () => {
    const dana = await driver();
    const rita = await rider();
    const offer = await post(dana, offerTrip());
    const wrong = await post(rita, requestTrip({ from: at(15, 1), to: at(5, 1) }));
    expect(await matches(dana, offer)).toEqual([]);
    expect(await matches(rita, wrong)).toEqual([]);
  });

  it('needs a time within 30 minutes of when the driver passes', async () => {
    const dana = await driver();
    const offer = await post(dana, offerTrip());
    const rita = await rider();
    // The driver is at the pickup about 8 minutes after leaving.
    for (const [minutes, found] of [
      [DRIVER_AT - 20, true],
      [DRIVER_AT - 23, false],
      [DRIVER_AT + 38, true],
      [DRIVER_AT + 40, false],
    ] as const) {
      const request = await post(rita, requestTrip({ minutes }));
      expect(await matches(rita, request), `${minutes}`).toHaveLength(found ? 1 : 0);
      expect(await matches(dana, offer), `${minutes}`).toHaveLength(found ? 1 : 0);
      await rita.as('DELETE', `/rides/${request.id}`);
    }
  });

  it('needs both the start and the end within 5 km of the road', async () => {
    const dana = await driver();
    const offer = await post(dana, offerTrip());
    const person = await rider();
    const cases: [string, ReturnType<typeof at>, ReturnType<typeof at>, number][] = [
      ['both near', at(5, 4), at(15, 4), 1],
      ['start too far', at(5, 7), at(15, 1), 0],
      ['end too far', at(5, 1), at(15, 7), 0],
    ];
    for (const [name, from, to, count] of cases) {
      const request = await post(person, requestTrip({ from, to }));
      expect(await matches(person, request), name).toHaveLength(count);
      expect(await matches(dana, offer), name).toHaveLength(count);
      await person.as('DELETE', `/rides/${request.id}`);
    }
  });

  it('leaves out a driver who has no seat left, and a full car sees nobody', async () => {
    const dana = await driver();
    const rita = await rider();
    const offer = await post(dana, offerTrip({ seats: 1 }));
    const request = await post(rita, requestTrip());
    expect(await matches(rita, request)).toHaveLength(1);
    await db.update(rides).set({ seatsLeft: 0 }).where(eq(rides.id, offer.id));
    expect(await matches(rita, request)).toEqual([]);
    expect(await matches(dana, offer)).toEqual([]);
  });

  it('never matches your own rides', async () => {
    const dana = await driver();
    const offer = await post(dana, offerTrip());
    const request = await post(dana, requestTrip({ minutes: DRIVER_AT + 60 }));
    // The same time as the offer, which the 30-minute rule would not allow to post.
    await db
      .update(rides)
      .set({ departAt: new Date(START + (DRIVER_AT + 10) * 60_000) })
      .where(eq(rides.id, request.id));
    expect(await matches(dana, offer)).toEqual([]);
    expect(await matches(dana, request)).toEqual([]);
  });

  it('leaves out rides that were cancelled, started or belong to someone who left', async () => {
    const dana = await driver();
    const rita = await rider();
    const offer = await post(dana, offerTrip());
    const request = await post(rita, requestTrip());
    expect(await matches(rita, request)).toHaveLength(1);

    await db.update(rides).set({ startedAt: now() }).where(eq(rides.id, offer.id));
    expect(await matches(rita, request)).toEqual([]);
    await db.update(rides).set({ startedAt: null }).where(eq(rides.id, offer.id));
    expect(await matches(rita, request)).toHaveLength(1);

    await db.update(rides).set({ status: 'cancelled' }).where(eq(rides.id, offer.id));
    expect(await matches(rita, request)).toEqual([]);
    await db.update(rides).set({ status: 'upcoming' }).where(eq(rides.id, offer.id));

    expect((await dana.as('DELETE', '/users/me')).status).toBe(200);
    expect(await matches(rita, request)).toEqual([]);
  });

  it('gives the drop after the pickup when a route passes the same area twice', async () => {
    const dana = await driver();
    // Out to 10 km and back to 0.5 km along the same road.
    const offer = await post(dana, {
      kind: 'offer',
      from: at(0),
      via: [at(10)],
      to: at(0.5),
    });
    const north = await rider('Nora', 'North');
    const south = await rider('Sam', 'South');
    // Time is the 8 and 12 minutes the driver needs to get to 3 km and, on the way back, to 8 km.
    const going = await post(
      north,
      requestTrip({ from: at(3, 1), to: at(8, 1), minutes: DRIVER_AT + 5 }),
    );
    const coming = await post(
      south,
      requestTrip({ from: at(8, 1), to: at(3, 1), minutes: DRIVER_AT + 15 }),
    );

    const [outbound] = (await matches(north, going)) as [Json];
    // The drop is on the way out, 8 km along, not on the way back at about 17 km.
    expect(outbound.id).toBe(offer.id);
    expect(outbound.drop.alongM).toBeGreaterThan(7000);
    expect(outbound.drop.alongM).toBeLessThan(8000);

    // Heading back is found on the second pass: the pickup is the nearest point, the first
    // pass at 8 km, and the drop is after it, on the way back.
    const [back] = (await matches(south, coming)) as [Json];
    expect(back.id).toBe(offer.id);
    expect(back.drop.alongM).toBeGreaterThan(back.pickup.alongM);
    expect(back.drop.alongM).toBeGreaterThan(15_000);
    expect(await matches(dana, offer)).toHaveLength(2);
  });

  it('needs a verified work email on both sides for a motorcycle', async () => {
    const dana = await driver();
    await dana.workEmail();
    await dana.as('PATCH', '/users/me/details', { vehicles: { car: null, bike: vehicle } });
    const offer = await post(dana, offerTrip({ poolType: 'bike', seats: 1 }));

    const plain = await rider('Pat', 'Plain');
    const verified = await rider('Vera', 'Verified');
    await verified.workEmail();
    const plainRequest = await post(plain, requestTrip());
    const verifiedRequest = await post(verified, requestTrip({ minutes: DRIVER_AT + 12 }));

    expect(await matches(plain, plainRequest, '?poolType=bike')).toEqual([]);
    expect(await matches(verified, verifiedRequest, '?poolType=bike')).toHaveLength(1);
    expect(await matches(verified, verifiedRequest, '?poolType=car')).toEqual([]);
    // The motorcycle driver sees only the rider with a verified work email.
    const forDriver = await matches(dana, offer);
    expect(forDriver.map((m) => m.personId)).toEqual([verified.id]);
    expect(forDriver[0]!.workEmailVerified).toBe(true);

    expect((await verified.as('GET', `/rides/${verifiedRequest.id}/matches/pools`)).body).toEqual({
      car: 0,
      bike: 1,
    });
    expect((await plain.as('GET', `/rides/${plainRequest.id}/matches/pools`)).body).toEqual({
      car: 0,
      bike: 0,
    });
    expect((await dana.as('GET', `/rides/${offer.id}/matches/pools`)).body).toEqual({
      car: 0,
      bike: 1,
    });
  });

  it('counts the car pool for a rider', async () => {
    const dana = await driver();
    const rita = await rider();
    await post(dana, offerTrip());
    const request = await post(rita, requestTrip());
    expect((await rita.as('GET', `/rides/${request.id}/matches/pools`)).body).toEqual({
      car: 1,
      bike: 0,
    });
  });

  it('only shows matches for your own open ride', async () => {
    const dana = await driver();
    const rita = await rider();
    const offer = await post(dana, offerTrip());
    expect((await rita.as('GET', `/rides/${offer.id}/matches`)).status).toBe(404);
    expect((await rita.as('GET', `/rides/${offer.id}/matches/pools`)).status).toBe(404);
    expect((await dana.as('GET', '/rides/not-an-id/matches')).status).toBe(404);
    await dana.as('DELETE', `/rides/${offer.id}`);
    expect((await dana.as('GET', `/rides/${offer.id}/matches`)).status).toBe(404);
  });

  it('needs a sign-in', async () => {
    for (const path of ['/rides/x/matches', '/rides/x/matches/pools', '/people/x', '/blocks']) {
      expect((await call('GET', path)).status, path).toBe(401);
    }
    expect((await call('POST', '/blocks', { id: 'x' })).status).toBe(401);
    expect((await call('DELETE', '/blocks/x')).status).toBe(401);
    expect((await call('POST', '/reports', { id: 'x', reason: 'other' })).status).toBe(401);
  });
});

describe('privacy of the driver’s ends', () => {
  it('never shows a point nearer to a driver’s start or end than the open line', async () => {
    const dana = await driver();
    const start = at(0);
    const end = at(22);
    const offer = await post(dana, offerTrip());
    const [row] = (
      await db.execute(sql`select
        st_distance(st_startpoint(open_line::geometry)::geography, from_point) as a,
        st_distance(st_endpoint(open_line::geometry)::geography, to_point) as b
        from rides where id = ${offer.id}`)
    ).rows as { a: number; b: number }[];
    // A straight road hides the whole 500 m. A winding one hides less in a straight line.
    expect(row!.a).toBeGreaterThan(490);
    expect(row!.b).toBeGreaterThan(490);

    // Someone posts requests all around the driver's home and end, looking for where they live.
    const seen: Point[] = [];
    const attacker = await rider();
    for (const km of [0.1, 0.4, 1.5, 21.6, 21.9]) {
      const request = await post(
        attacker,
        requestTrip({
          from: at(km, 0.2),
          to: km < 5 ? at(12, 0.2) : at(3, 0.2),
          minutes: DRIVER_AT + 5,
        }),
      );
      for (const match of await matches(attacker, request)) {
        seen.push(match.pickup, match.drop, ...(match.route ?? []), match.from, match.to);
      }
      await attacker.as('DELETE', `/rides/${request.id}`);
    }
    // Nothing the attackers saw lies closer than the open line's ends.
    expect(seen.length).toBeGreaterThan(0);
    for (const point of seen.filter(Boolean)) {
      expect(distanceM(point, start), 'start').toBeGreaterThan(490);
      expect(distanceM(point, end), 'end').toBeGreaterThan(490);
    }
  });
});

describe('blocks', () => {
  it('hides people from each other in both directions, and shows them again when unblocked', async () => {
    const dana = await driver();
    const rita = await rider();
    const offer = await post(dana, offerTrip());
    const request = await post(rita, requestTrip());
    expect(await matches(rita, request)).toHaveLength(1);

    expect((await rita.as('POST', '/blocks', { id: dana.id })).status).toBe(200);
    // Twice is the same as once.
    expect((await rita.as('POST', '/blocks', { id: dana.id })).status).toBe(200);
    expect(await matches(rita, request)).toEqual([]);
    expect(await matches(dana, offer)).toEqual([]);
    expect((await rita.as('GET', `/people/${dana.id}`)).status).toBe(404);
    expect((await dana.as('GET', `/people/${rita.id}`)).status).toBe(404);
    expect((await rita.as('GET', '/rides/' + request.id + '/matches/pools')).body.car).toBe(0);

    expect((await rita.as('GET', '/blocks')).body).toEqual([{ id: dana.id, name: 'Dana D.' }]);
    // The person blocked does not learn it from their own list.
    expect((await dana.as('GET', '/blocks')).body).toEqual([]);

    expect((await rita.as('DELETE', `/blocks/${dana.id}`)).status).toBe(200);
    expect((await rita.as('DELETE', `/blocks/${dana.id}`)).status).toBe(200);
    expect(await matches(rita, request)).toHaveLength(1);
    expect(await matches(dana, offer)).toHaveLength(1);

    // And the other way round.
    await dana.as('POST', '/blocks', { id: rita.id });
    expect(await matches(rita, request)).toEqual([]);
    expect(await matches(dana, offer)).toEqual([]);
    expect(await db.select().from(blocks)).toHaveLength(1);
  });

  it('refuses to block yourself, someone who is not there, or something that is not a person', async () => {
    const rita = await rider();
    const gone = await rider();
    await gone.as('DELETE', '/users/me');
    expect((await rita.as('POST', '/blocks', { id: rita.id })).body.message).toMatch(/yourself/);
    expect((await rita.as('POST', '/blocks', { id: gone.id })).status).toBe(404);
    expect((await rita.as('POST', '/blocks', { id: 'nobody' })).status).toBe(404);
    expect((await rita.as('POST', '/blocks', {})).status).toBe(400);
    expect((await rita.as('DELETE', '/blocks/nobody')).status).toBe(200);
  });
});

describe('profiles', () => {
  it('shows what a co-rider chose to share and nothing private', async () => {
    const dana = await driver();
    const rita = await rider();
    await dana.workEmail();
    await dana.as('PATCH', '/users/me/details', {
      designation: 'Analyst',
      skills: ['Finance'],
      interests: ['Music'],
      birthDate: '1990-05-17',
      showPhone: true,
    });
    const res = await rita.as('GET', `/people/${dana.id}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      id: dana.id,
      name: 'Dana D.',
      reviews: 0,
      workEmailVerified: true,
      completedRides: 0,
      role: 'Analyst',
      skills: ['Finance'],
      interests: ['Music'],
    });
    expect(res.body.rating).toBeUndefined();
    expect(res.body.tier).toBeUndefined();
    const text = JSON.stringify(res.body);
    for (const secret of ['+1415', '1990', 'example.com', '7ABC123', 'phone', 'plate', 'Driver']) {
      expect(text, secret).not.toContain(secret);
    }
  });

  it('is 404 for someone who left, never existed or is not an id', async () => {
    const rita = await rider();
    const gone = await rider();
    await gone.as('DELETE', '/users/me');
    for (const id of [gone.id, '00000000-0000-4000-8000-000000000000', 'nobody']) {
      expect((await rita.as('GET', `/people/${id}`)).status, id).toBe(404);
    }
  });
});

describe('reports', () => {
  it('stores a report, including about someone who left or is blocked', async () => {
    const rita = await rider();
    const dana = await driver();
    const res = await rita.as('POST', '/reports', {
      id: dana.id,
      reason: 'unsafe',
      details: '  Drove too fast  ',
    });
    expect(res.status).toBe(200);
    await rita.as('POST', '/blocks', { id: dana.id });
    await dana.as('DELETE', '/users/me');
    expect((await rita.as('POST', '/reports', { id: dana.id, reason: 'no-show' })).status).toBe(
      200,
    );

    const saved = await db.select().from(reports).orderBy(reports.createdAt);
    expect(saved.map((r) => [r.reason, r.details, r.status, r.reporterId, r.reportedId])).toEqual([
      ['unsafe', 'Drove too fast', 'open', rita.id, dana.id],
      ['no-show', '', 'open', rita.id, dana.id],
    ]);
  });

  it('refuses a bad report', async () => {
    const rita = await rider();
    const other = await rider();
    const send = (body: object) => rita.as('POST', '/reports', body);
    expect((await send({ id: rita.id, reason: 'other' })).body.message).toMatch(/yourself/);
    expect((await send({ id: other.id, reason: 'rude' })).status).toBe(400);
    expect((await send({ id: other.id, reason: 'other', details: 'x'.repeat(501) })).status).toBe(
      400,
    );
    expect(
      (await send({ id: '00000000-0000-4000-8000-000000000000', reason: 'other' })).status,
    ).toBe(404);
    expect((await send({ id: 'nobody', reason: 'other' })).status).toBe(404);
    expect(await db.select().from(reports)).toEqual([]);
  });
});
