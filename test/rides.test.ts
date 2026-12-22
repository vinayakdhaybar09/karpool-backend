import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { companies, entitlements, rides, users, workEmails } from '../src/db/schema.ts';
import { pathLengthM } from '../src/lib/geo.ts';
import { createPrimeService } from '../src/modules/prime/service.ts';
import { suggestPrice } from '../src/modules/rides/pricing.ts';
import type { RoutingProvider } from '../src/providers/routing/index.ts';
import { createLocalRouting } from '../src/providers/routing/local.ts';
import { emptyTables, serve, testConfig, testDatabase } from './helpers.ts';

const { orm: db } = testDatabase();
const CODE = '4321';
const START = Date.parse('2026-12-22T12:00:00Z');
let time = START;
const now = () => new Date(time);
const later = (minutes: number) => new Date(START + minutes * 60_000).toISOString();

let routingCalls = 0;
const local = createLocalRouting();
const routing: RoutingProvider = {
  routes: (stops) => {
    routingCalls += 1;
    return local.routes(stops);
  },
};

let api: Awaited<ReturnType<typeof serve>>;
beforeAll(async () => {
  api = await serve({ now, routing, config: { ...testConfig, DEV_OTP_CODE: CODE } });
});
beforeEach(async () => {
  time = START;
  await emptyTables(db);
});
afterAll(async () => {
  await api.close();
  await testDatabase().close();
});

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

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

const home = {
  id: 'p-home',
  name: 'Maple Court Apartments',
  address: 'Sunnyvale, CA',
  latitude: 37.3688,
  longitude: -122.0363,
};
const office = {
  id: 'p-office',
  name: 'Example Technologies',
  address: 'Palo Alto, CA',
  latitude: 37.4419,
  longitude: -122.143,
};
const station = {
  id: 'p3',
  name: 'Sunnyvale Caltrain',
  address: 'Sunnyvale, CA',
  latitude: 37.3784,
  longitude: -122.0308,
};

let phones = 0;
async function signIn() {
  const phone = `+141555502${String(10 + (phones++ % 80)).padStart(2, '0')}`;
  await call('POST', '/auth/otp/send', { phone });
  const { body } = await call('POST', '/auth/otp/verify', { phone, code: CODE });
  const token = body.token as string;
  const [user] = await db.select().from(users).where(eq(users.phone, phone));
  const as = (method: string, path: string, data?: object) => call(method, path, data, token);
  return {
    id: user!.id,
    as,
    prime: () => createPrimeService(db, now).grant(user!.id, 'prime-4', 'support'),
    car: () => as('PATCH', '/users/me/details', { vehicles: { car: vehicle, bike: null } }),
    bike: () => as('PATCH', '/users/me/details', { vehicles: { car: null, bike: vehicle } }),
    workEmail: async () => {
      const [company] = await db.insert(companies).values({ name: 'Example Corp' }).returning();
      await db.insert(workEmails).values({
        userId: user!.id,
        email: `rider${phones}@example.com`,
        companyId: company!.id,
        verifiedAt: now(),
      });
    },
  };
}
type Person = Awaited<ReturnType<typeof signIn>>;

const vehicle = { model: 'Honda Civic', plate: '7ABC123', state: 'CA', fuel: 'gas', color: 'blue' };

/** Asks for routes, then builds what the app would send. */
async function offer(person: Person, change: Json = {}) {
  const trip = { from: change.from ?? home, to: change.to ?? office };
  const via = change.viaPoints ?? [];
  const { body: routes } = await person.as('POST', '/routes', { ...trip, via });
  return {
    kind: 'offer',
    poolType: 'car',
    ...trip,
    viaPoints: via,
    via: routes[0].via,
    route: routes[0].path,
    routeToken: routes[0].routeToken,
    departAt: later(60),
    seats: 3,
    ...change,
  };
}

async function driver() {
  const person = await signIn();
  await person.prime();
  await person.car();
  return person;
}

describe('access', () => {
  it('needs Prime to post, and only while it lasts', async () => {
    const person = await signIn();
    await person.car();
    const body = await offer(person);

    const refused = await person.as('POST', '/rides', body);
    expect(refused.status).toBe(402);
    expect((await person.as('GET', '/subscriptions/me')).body).toEqual({
      access: { allowed: false, note: 'Get Prime to post, request and accept rides.' },
      subscription: null,
    });

    await person.prime();
    expect((await person.as('GET', '/subscriptions/me')).body).toMatchObject({
      access: { allowed: true, note: '' },
      subscription: { planId: 'prime-4', weeks: 4 },
    });
    const posted = await person.as('POST', '/rides', body);
    expect(posted.status).toBe(200);

    // Four weeks and a day later. The access token is older than its life too, so ask directly.
    time += 29 * 24 * 3_600_000;
    expect(await createPrimeService(db, now).access(person.id)).toMatchObject({ allowed: false });
  });

  it('adds new weeks after the current end', async () => {
    const person = await signIn();
    const first = await person.prime();
    const second = await person.prime();
    expect(second.getTime() - first.getTime()).toBe(28 * 24 * 3_600_000);
  });

  it('lists the three plans', async () => {
    const person = await signIn();
    const { body } = await person.as('GET', '/subscriptions/plans');
    expect(body.map((p: Json) => [p.id, p.price, p.discount])).toEqual([
      ['prime-4', 1200, 200],
      ['prime-12', 3600, 900],
      ['prime-24', 7200, 2200],
    ]);
  });

  it('needs a sign-in everywhere', async () => {
    for (const [method, path] of [
      ['GET', '/rides?status=upcoming'],
      ['POST', '/rides'],
      ['PATCH', '/rides/x'],
      ['DELETE', '/rides/x'],
      ['POST', '/routes'],
      ['POST', '/places/reverse'],
      ['GET', '/places/search?q=cal'],
      ['GET', '/places/recent'],
      ['GET', '/subscriptions/me'],
    ] as const) {
      expect((await call(method, path)).status, `${method} ${path}`).toBe(401);
    }
  });
});

describe('places and routes', () => {
  it('searches, names a point, and lists saved and recent places', async () => {
    const person = await driver();
    expect((await person.as('GET', '/places/search?q=caltrain')).body).toHaveLength(2);
    expect((await person.as('GET', '/places/search?q=c')).body).toEqual([]);
    const pin = await person.as('POST', '/places/reverse', { latitude: 37.4, longitude: -122.1 });
    expect(pin.body).toMatchObject({ id: 'pin-37.40000,-122.10000', name: 'Pinned location' });

    expect((await person.as('GET', '/places/saved')).body).toEqual([]);
    await person.as('POST', '/commutes', {
      home,
      office,
      days: ['mon'],
      leaveHome: '08:30',
      leaveOffice: '17:30',
      timeZone: 'America/Los_Angeles',
    });
    expect((await person.as('GET', '/places/saved')).body).toHaveLength(2);

    await person.as('POST', '/rides', await offer(person, { to: station }));
    expect((await person.as('GET', '/places/recent')).body).toEqual([station]);
  });

  it('gives up to three routes and asks the map service once for the same trip', async () => {
    const person = await driver();
    const before = routingCalls;
    const trip = { from: station, to: office };
    const first = await person.as('POST', '/routes', trip);
    const second = await person.as('POST', '/routes', trip);
    expect(routingCalls - before).toBe(1);
    expect(first.body.map((r: Json) => r.id)).toEqual(['0', '1', '2']);
    // Each person gets their own token, even for a cached route.
    expect(second.body[0].routeToken).not.toBe(first.body[0].routeToken);
  });

  it('refuses a trip that is not valid', async () => {
    const person = await driver();
    const res = await person.as('POST', '/routes', { from: home });
    expect(res.status).toBe(400);
  });
});

describe('posting', () => {
  it('uses the server route and distance, and stores both lines the right way round', async () => {
    const person = await driver();
    const body = await offer(person);
    const res = await person.as('POST', '/rides', { ...body, route: [home, station] });
    expect(res.status).toBe(200);
    expect(res.body.route).toEqual(body.route);
    expect(res.body.distanceM).toBe(Math.round(pathLengthM(body.route)));
    expect(res.body).toMatchObject({ status: 'upcoming', seats: 3, seatsLeft: 3 });
    expect(res.body.pricePerSeat).toBe(suggestPrice(res.body.distanceM, 3).suggested);

    const { rows } = await db.execute(sql`
      select st_x(from_point::geometry) as lng, st_y(from_point::geometry) as lat,
             st_length(line) as full, st_length(open_line) as open,
             st_distance(st_startpoint(open_line::geometry)::geography, from_point) as start_gap,
             st_distance(st_endpoint(open_line::geometry)::geography, to_point) as end_gap
      from rides`);
    const row = rows[0] as Record<string, number>;
    expect(row.lng).toBeCloseTo(home.longitude);
    expect(row.lat).toBeCloseTo(home.latitude);
    // 500 m along the road is cut from each end. On a winding road that is less in a straight line.
    expect(row.full! - row.open!).toBeGreaterThan(950);
    expect(row.full! - row.open!).toBeLessThan(1050);
    expect(row.start_gap).toBeGreaterThan(100);
    expect(row.end_gap).toBeGreaterThan(100);
    const [saved] = await db.select().from(rides);
    expect(saved!.roads.length).toBeGreaterThan(0);
  });

  it('keeps the price inside the range and the seats inside the limit', async () => {
    const person = await driver();
    const body = await offer(person);
    const { min, max } = suggestPrice(pathLengthM(body.route), 3);
    for (const pricePerSeat of [min - 50, max + 50]) {
      const res = await person.as('POST', '/rides', { ...body, pricePerSeat });
      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/Choose a price from/);
    }
    expect((await person.as('POST', '/rides', { ...body, seats: 5 })).status).toBe(400);
    const top = await person.as('POST', '/rides', { ...body, pricePerSeat: max });
    expect(top.body.pricePerSeat).toBe(max);
  });

  it('refuses a past time, the same place, a missing vehicle and a made-up route', async () => {
    const person = await signIn();
    await person.prime();
    const body = await offer(person);
    expect((await person.as('POST', '/rides', body)).body.message).toBe('Add your car first.');
    await person.car();
    const refused = async (change: Json) =>
      await person.as('POST', '/rides', { ...body, ...change });
    expect((await refused({ departAt: later(-16) })).body.message).toMatch(/time has passed/);
    expect((await refused({ to: home })).body.message).toMatch(/same place/);
    expect((await refused({ routeToken: undefined })).body.message).toBe('Choose the route again.');
    // A real route, but for another trip.
    expect((await refused({ to: station })).body.message).toBe('Choose the route again.');
    expect((await refused({ departAt: later(-14) })).status).toBe(200);
  });

  it('refuses someone else’s route and an old one', async () => {
    const [mine, theirs] = [await driver(), await driver()];
    const body = await offer(mine);
    expect((await theirs.as('POST', '/rides', body)).status).toBe(400);
    time += 25 * 3_600_000;
    const stale = await mine.as('POST', '/rides', { ...body, departAt: later(26 * 60) });
    expect(stale.status).toBeGreaterThanOrEqual(400);
  });

  it('needs a verified work email for a motorcycle, which has one seat', async () => {
    const person = await signIn();
    await person.prime();
    await person.bike();
    const body = await offer(person, { poolType: 'bike', seats: 1 });
    expect((await person.as('POST', '/rides', body)).body.message).toMatch(/work email/);
    await person.workEmail();
    expect((await person.as('POST', '/rides', { ...body, seats: 2 })).status).toBe(400);
    expect((await person.as('POST', '/rides', body)).body).toMatchObject({ poolType: 'bike' });
  });

  it('gives a seat request one seat and no price, without a vehicle', async () => {
    const person = await signIn();
    await person.prime();
    const body = await offer(person, { kind: 'request', seats: 3, pricePerSeat: 500 });
    const res = await person.as('POST', '/rides', body);
    expect(res.body).toMatchObject({ kind: 'request', seats: 1, seatsLeft: 1 });
    expect(res.body.pricePerSeat).toBeUndefined();
  });

  it('posts once when the same ride arrives twice, together or soon after', async () => {
    const person = await driver();
    const body = await offer(person);
    const [a, b] = await Promise.all([
      person.as('POST', '/rides', body),
      person.as('POST', '/rides', body),
    ]);
    const c = await person.as('POST', '/rides', body);
    expect(new Set([a.body.id, b.body.id, c.body.id]).size).toBe(1);
  });

  it('refuses a second ride within 30 minutes, before or after', async () => {
    const person = await driver();
    const body = await offer(person);
    const first = await person.as('POST', '/rides', body);
    expect(first.status).toBe(200);
    // The same ride sent again a minute later is a new post, so it is refused too.
    time += 61_000;
    for (const minutes of [60, 60 + 29, 60 - 29]) {
      const res = await person.as('POST', '/rides', { ...body, departAt: later(minutes) });
      expect(res.status, `${minutes}`).toBe(409);
      expect(res.body.message).toMatch(/within 30 minutes/);
    }
    // Exactly 30 minutes apart is allowed, on either side.
    expect((await person.as('POST', '/rides', { ...body, departAt: later(60 + 30) })).status).toBe(
      200,
    );
    expect((await person.as('POST', '/rides', { ...body, departAt: later(60 - 30) })).status).toBe(
      200,
    );
    // A seat request counts too, and so does a different trip.
    const request = await offer(person, { kind: 'request', to: station, departAt: later(60) });
    expect((await person.as('POST', '/rides', request)).status).toBe(409);
  });

  it('does not count cancelled rides or other people', async () => {
    const person = await driver();
    const other = await driver();
    const body = await offer(person);
    const first = await person.as('POST', '/rides', body);
    expect((await other.as('POST', '/rides', await offer(other))).status).toBe(200);
    await person.as('DELETE', `/rides/${first.body.id}`);
    time += 61_000;
    expect((await person.as('POST', '/rides', body)).status).toBe(200);
  });
});

describe('changing and cancelling', () => {
  async function posted() {
    const person = await driver();
    const body = await offer(person, { viaPoints: [station] });
    const { body: ride } = await person.as('POST', '/rides', body);
    return { person, ride, body };
  }

  it('keeps the saved route when only time, seats and price change', async () => {
    const { person, ride, body } = await posted();
    const { max } = suggestPrice(ride.distanceM, 2);
    const res = await person.as('PATCH', `/rides/${ride.id}`, {
      ...body,
      routeToken: undefined,
      route: [home, office],
      departAt: later(90),
      seats: 2,
      pricePerSeat: max,
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      seats: 2,
      seatsLeft: 2,
      pricePerSeat: max,
      departAt: later(90),
    });
    expect(res.body.route).toEqual(ride.route);
  });

  it('refuses a new time within 30 minutes of another ride, but not its own', async () => {
    const { person, ride, body } = await posted();
    const second = await person.as('POST', '/rides', { ...body, departAt: later(60 + 120) });
    expect(second.status).toBe(200);
    const clash = await person.as('PATCH', `/rides/${second.body.id}`, {
      departAt: later(60 + 20),
    });
    expect(clash.status).toBe(409);
    expect(clash.body.message).toMatch(/within 30 minutes/);
    // Moving a ride a few minutes is fine when nothing else is near.
    const nudge = await person.as('PATCH', `/rides/${ride.id}`, { departAt: later(60 - 10) });
    expect(nudge.status).toBe(200);
  });

  it('needs a new route when the trip changes', async () => {
    const { person, ride } = await posted();
    const path = `/rides/${ride.id}`;
    const without = await person.as('PATCH', path, { viaPoints: [] });
    expect(without.body.message).toBe('Choose the route again.');
    const fresh = await offer(person, { viaPoints: [] });
    const res = await person.as('PATCH', path, { ...fresh, departAt: ride.departAt });
    expect(res.status).toBe(200);
    expect(res.body.viaPoints).toBeUndefined();
    expect(res.body.distanceM).not.toBe(ride.distanceM);
  });

  it('cancels without deleting, and does not need Prime to do it', async () => {
    const { person, ride } = await posted();
    expect((await person.as('GET', `/rides/${ride.id}/affected`)).body).toEqual({ people: 0 });
    await db.delete(entitlements);
    expect((await person.as('DELETE', `/rides/${ride.id}`)).status).toBe(200);
    expect((await person.as('GET', '/rides?status=upcoming')).body).toEqual([]);
    expect((await person.as('DELETE', `/rides/${ride.id}`)).status).toBe(404);
    const [row] = await db.select().from(rides);
    expect(row!.status).toBe('cancelled');
  });

  it('refuses a ride with someone confirmed or already started', async () => {
    const { person, ride } = await posted();
    await db.update(rides).set({ seatsLeft: 2 });
    const res = await person.as('PATCH', `/rides/${ride.id}`, { departAt: later(90) });
    expect(res.status).toBe(409);
    await db.update(rides).set({ startedAt: now() });
    expect((await person.as('DELETE', `/rides/${ride.id}`)).body.message).toMatch(/started/);
  });

  it('hides other people’s rides', async () => {
    const { ride } = await posted();
    const other = await driver();
    expect((await other.as('GET', '/rides?status=upcoming')).body).toEqual([]);
    for (const [method, path] of [
      ['PATCH', `/rides/${ride.id}`],
      ['DELETE', `/rides/${ride.id}`],
      ['GET', `/rides/${ride.id}/affected`],
      ['DELETE', '/rides/not-an-id'],
    ] as const) {
      const res = await other.as(method, path, method === 'PATCH' ? { seats: 1 } : undefined);
      expect(res.status, `${method} ${path}`).toBe(404);
    }
  });

  it('removes rides and routes when the account is deleted', async () => {
    const { person } = await posted();
    expect((await person.as('DELETE', '/users/me')).status).toBe(200);
    const { rows } = await db.execute(
      sql`select (select count(*) from rides) + (select count(*) from route_options) as n`,
    );
    expect(Number((rows[0] as { n: string }).n)).toBe(0);
  });
});
