import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { notifications, rideRequests, rides, users } from '../src/db/schema.ts';
import { distanceM, pathLengthM, type Point } from '../src/lib/geo.ts';
import { createPrimeService } from '../src/modules/prime/service.ts';
import type { RoutingProvider } from '../src/providers/routing/index.ts';
import { emptyTables, serve, testConfig, testDatabase } from './helpers.ts';

vi.setConfig({ testTimeout: 60_000 });

const { orm: db } = testDatabase();
const CODE = '4321';
const START = Date.parse('2026-12-22T12:00:00Z');
let time = START;
const now = () => new Date(time);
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
  time = START;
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
const at = (km: number, east = 0) => ({
  id: `at-${km}-${east}`,
  name: `Place ${km} ${east}`,
  address: 'Sunnyvale, CA',
  latitude: 37.3 + km * KM_LAT,
  longitude: -122 + east * KM_LON,
});

let phones = 0;
async function signIn(first: string, last: string, prime = true) {
  const phone = `+141555503${String(10 + (phones++ % 80)).padStart(2, '0')}`;
  await call('POST', '/auth/otp/send', { phone });
  const { body } = await call('POST', '/auth/otp/verify', { phone, code: CODE });
  const token = body.token as string;
  await db.update(users).set({ firstName: first, lastName: last }).where(eq(users.phone, phone));
  const [user] = await db.select().from(users).where(eq(users.phone, phone));
  if (prime) await createPrimeService(db, now).grant(user!.id, 'prime-4', 'support');
  const as = (method: string, path: string, data?: object) => call(method, path, data, token);
  return { id: user!.id, phone, as };
}
type Person = Awaited<ReturnType<typeof signIn>>;

const vehicle = { model: 'Honda Civic', plate: '7ABC123', state: 'CA', fuel: 'gas', color: 'blue' };
async function driver(first = 'Dana', last = 'Driver') {
  const person = await signIn(first, last);
  await person.as('PATCH', '/users/me/details', { vehicles: { car: vehicle, bike: null } });
  return person;
}
const rider = (first = 'Rita', last = 'Rider') => signIn(first, last);

interface Trip {
  kind: 'offer' | 'request';
  from: ReturnType<typeof at>;
  to: ReturnType<typeof at>;
  minutes?: number;
  seats?: number;
}

async function post(person: Person, trip: Trip) {
  const { from, to } = trip;
  const { body: routes } = await person.as('POST', '/routes', { from, to, via: [] });
  const res = await person.as('POST', '/rides', {
    kind: trip.kind,
    poolType: 'car',
    from,
    to,
    via: routes[0].via,
    route: routes[0].path,
    routeToken: routes[0].routeToken,
    departAt: later(trip.minutes ?? DRIVER_AT),
    seats: trip.seats ?? (trip.kind === 'offer' ? 3 : 1),
  });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body as Json;
}
const offerTrip = (seats = 3): Trip => ({ kind: 'offer', from: at(0), to: at(22), seats });
/** A rider who gets in 5 km along the road, 1 km to its east, and out 15 km along. */
const seatTrip = (): Trip => ({
  kind: 'request',
  from: at(5, 1),
  to: at(15, 1),
  minutes: DRIVER_AT + 10,
});

/** A driver with a ride, and a rider whose trip fits it. */
async function pair(seats = 3) {
  const dana = await driver();
  const rita = await rider();
  const offer = await post(dana, offerTrip(seats));
  const seat = await post(rita, seatTrip());
  return { dana, rita, offer, seat };
}

const send = (from: Person, mine: Json, theirs: Json) =>
  from.as('POST', '/ride-requests', { rideId: mine.id, matchId: theirs.id });
const requestsOn = async (person: Person, ride: Json) =>
  (await person.as('GET', `/rides/${ride.id}/requests`)).body as Json[];
const peopleOn = async (person: Person, ride: Json) =>
  (await person.as('GET', `/rides/${ride.id}/people`)).body as Json[];
const notificationsOf = async (person: Person) =>
  (await person.as('GET', '/notifications')).body as Json[];
const rideOf = async (_person: Person, ride: Json) => {
  const [row] = await db.select().from(rides).where(eq(rides.id, ride.id));
  return row!;
};
const act = (person: Person, id: string, action: string) =>
  person.as('POST', `/ride-requests/${id}/${action}`);
const matches = async (person: Person, ride: Json) =>
  (await person.as('GET', `/rides/${ride.id}/matches`)).body as Json[];
/** True when a point appears anywhere in a response. */
function contains(value: unknown, point: Point): boolean {
  if (Array.isArray(value)) return value.some((v) => contains(v, point));
  if (value && typeof value === 'object') {
    const o = value as Record<string, unknown>;
    if (typeof o.latitude === 'number' && typeof o.longitude === 'number') {
      if (distanceM(o as unknown as Point, point) < 5) return true;
    }
    return Object.values(o).some((v) => contains(v, point));
  }
  return false;
}

describe('sending a request', () => {
  it('shows a waiting request to both, and tells the other person', async () => {
    const { dana, rita, offer, seat } = await pair();
    const sent = await send(rita, seat, offer);
    expect(sent.status).toBe(200);
    expect(sent.body).toMatchObject({ status: 'waiting' });

    const [mine] = (await requestsOn(rita, seat)) as [Json];
    expect(mine).toMatchObject({
      id: sent.body.id,
      rideId: seat.id,
      direction: 'sent',
      status: 'waiting',
      match: { id: offer.id, personId: dana.id, name: 'Dana D.' },
    });
    const [theirs] = (await requestsOn(dana, offer)) as [Json];
    expect(theirs).toMatchObject({
      id: sent.body.id,
      rideId: offer.id,
      direction: 'received',
      status: 'waiting',
      match: { id: seat.id, personId: rita.id, name: 'Rita R.' },
    });
    // Nobody is told their own request, and the driver is told on their own ride.
    expect(await notificationsOf(rita)).toEqual([]);
    const told = await notificationsOf(dana);
    expect(told).toHaveLength(1);
    expect(told[0]).toMatchObject({ kind: 'request', rideId: offer.id, read: false });
    expect(told[0]!.message).toContain('Rita R.');
    expect(told[0]!.message).toContain('Place 22 0');
    expect(JSON.stringify(told)).not.toContain('Place 15 1');
  });

  it('works from the driver’s side too, as an offer', async () => {
    const { dana, rita, offer, seat } = await pair();
    const sent = await send(dana, offer, seat);
    expect(sent.status).toBe(200);
    expect(((await requestsOn(dana, offer)) as [Json])[0]).toMatchObject({
      direction: 'sent',
      status: 'waiting',
    });
    expect(((await requestsOn(rita, seat)) as [Json])[0]).toMatchObject({
      direction: 'received',
      status: 'waiting',
    });
    const [told] = await notificationsOf(rita);
    expect(told).toMatchObject({ kind: 'request', rideId: seat.id });
    expect(told!.message).toContain('Place 15 1');
    expect(told!.message).not.toContain('Place 22 0');
    // The rider hears nothing about the driver's exact end.
    expect(JSON.stringify(told)).not.toContain('Place 0 0');
  });

  it('returns the first request when sent again, also from two taps at once', async () => {
    const { rita, offer, seat } = await pair();
    const results = await Promise.all([1, 2, 3, 4].map(() => send(rita, seat, offer)));
    expect(results.every((r) => r.status === 200)).toBe(true);
    expect(new Set(results.map((r) => r.body.id)).size).toBe(1);
    expect(await db.select().from(rideRequests)).toHaveLength(1);
  });

  it('answers a repeat with the first request, even after Prime ends', async () => {
    const { rita, offer, seat } = await pair();
    const first = await send(rita, seat, offer);
    await db.execute(sql`truncate entitlements`);
    expect((await send(rita, seat, offer)).body.id).toBe(first.body.id);
  });

  it('refuses without Prime', async () => {
    const dana = await driver();
    const offer = await post(dana, offerTrip());
    const rita = await rider();
    const seat = await post(rita, seatTrip());
    await db.execute(sql`truncate entitlements`);
    const res = await send(rita, seat, offer);
    expect(res.status).toBe(402);
    expect(await db.select().from(rideRequests)).toHaveLength(0);
  });

  it('refuses rides that do not match, are not yours, or belong to a blocked person', async () => {
    const { dana, rita, offer, seat } = await pair();
    // A ride that is not near.
    const far = await post(await driver('Far', 'Away'), {
      kind: 'offer',
      from: at(0, 30),
      to: at(22, 30),
    });
    expect((await send(rita, seat, far)).status).toBe(404);
    // Not a ride: a made-up, and a malformed id.
    expect((await send(rita, seat, { id: '00000000-0000-4000-8000-000000000000' })).status).toBe(
      404,
    );
    expect((await send(rita, seat, { id: 'abc' })).status).toBe(404);
    // Someone else's ride as "mine".
    expect((await send(rita, offer, seat)).status).toBe(404);
    // Two offers, or two seat requests, never fit.
    const second = await post(await driver('Dee', 'Two'), offerTrip());
    expect((await send(dana, offer, second)).status).toBe(404);
    // Blocked either way looks like the ride is gone.
    await dana.as('POST', '/blocks', { id: rita.id });
    expect((await send(rita, seat, offer)).status).toBe(404);
    expect((await send(dana, offer, seat)).status).toBe(404);
  });

  it('checks the input and the session', async () => {
    const { rita } = await pair();
    expect((await rita.as('POST', '/ride-requests', {})).status).toBe(400);
    expect((await call('POST', '/ride-requests', { rideId: 'a', matchId: 'b' })).status).toBe(401);
    for (const path of ['/rides/x/requests', '/rides/x/people', '/notifications']) {
      expect((await call('GET', path)).status, path).toBe(401);
    }
    for (const action of ['accept', 'decline', 'withdraw', 'cancel']) {
      expect((await call('POST', `/ride-requests/x/${action}`)).status, action).toBe(401);
    }
    expect((await call('POST', '/notifications/read')).status).toBe(401);
  });

  it('refuses a driver whose vehicle is gone', async () => {
    const { dana, offer, seat } = await pair();
    await dana.as('PATCH', '/users/me/details', { vehicles: { car: null, bike: null } });
    const res = await send(dana, offer, seat);
    expect(res.status).toBe(409);
    expect(res.body.message).toContain('Add your car first');
  });

  it('never matches a pair again while a request is open, and does again after a decline', async () => {
    const { dana, rita, offer, seat } = await pair();
    expect(await matches(rita, seat)).toHaveLength(1);
    const { body } = await send(rita, seat, offer);
    expect(await matches(rita, seat)).toHaveLength(0);
    expect(await matches(dana, offer)).toHaveLength(0);
    await act(dana, body.id, 'decline');
    expect(await matches(rita, seat)).toHaveLength(1);
    expect(await matches(dana, offer)).toHaveLength(1);
  });
});

describe('answering', () => {
  it('accepts: both see it, seats drop by one, and the price is saved', async () => {
    const { dana, rita, offer, seat } = await pair();
    const { body } = await send(rita, seat, offer);
    expect((await act(dana, body.id, 'accept')).status).toBe(200);

    expect(((await requestsOn(dana, offer)) as [Json])[0]).toMatchObject({
      status: 'accepted',
      direction: 'received',
    });
    expect(((await requestsOn(rita, seat)) as [Json])[0]).toMatchObject({
      status: 'accepted',
      direction: 'sent',
    });
    const driverRide = await rideOf(dana, offer);
    const seatRide = await rideOf(rita, seat);
    expect(driverRide.seatsLeft).toBe(2);
    expect(seatRide.seatsLeft).toBe(0);
    expect(seatRide.priceCents).toBe(offer.pricePerSeat);
    const [row] = await db.select().from(rideRequests);
    expect(row!.priceCents).toBe(offer.pricePerSeat);

    const told = await notificationsOf(rita);
    expect(told[0]).toMatchObject({ kind: 'accepted', rideId: seat.id });
    expect(told[0]!.message).toContain('Dana D.');
    // The rider is not offered more drivers once seated.
    expect(await matches(rita, seat)).toEqual([]);
    // Repeated taps change nothing.
    expect((await act(dana, body.id, 'accept')).status).toBe(200);
    expect((await rideOf(dana, offer)).seatsLeft).toBe(2);
    expect(await notificationsOf(rita)).toHaveLength(1);
  });

  it('lets a rider accept a driver’s offer', async () => {
    const { dana, rita, offer, seat } = await pair();
    const { body } = await send(dana, offer, seat);
    expect((await act(dana, body.id, 'accept')).status).toBe(403);
    expect((await act(rita, body.id, 'accept')).status).toBe(200);
    expect((await rideOf(dana, offer)).seatsLeft).toBe(2);
    expect((await notificationsOf(dana))[0]).toMatchObject({ kind: 'accepted', rideId: offer.id });
  });

  it('declines: both see declined, and only the receiver may decline', async () => {
    const { dana, rita, offer, seat } = await pair();
    const { body } = await send(rita, seat, offer);
    expect((await act(rita, body.id, 'decline')).status).toBe(403);
    expect((await act(dana, body.id, 'decline')).status).toBe(200);
    expect(((await requestsOn(dana, offer)) as [Json])[0]).toMatchObject({
      status: 'declined',
      direction: 'received',
    });
    expect(((await requestsOn(rita, seat)) as [Json])[0]).toMatchObject({
      status: 'declined',
      direction: 'sent',
    });
    expect((await notificationsOf(rita))[0]).toMatchObject({ kind: 'declined', rideId: seat.id });
    // Again is fine, but a closed request cannot be accepted.
    expect((await act(dana, body.id, 'decline')).status).toBe(200);
    expect((await act(dana, body.id, 'accept')).status).toBe(409);
    expect((await rideOf(dana, offer)).seatsLeft).toBe(3);
  });

  it('withdraws: both see withdrawn, and only the sender may withdraw', async () => {
    const { dana, rita, offer, seat } = await pair();
    const { body } = await send(rita, seat, offer);
    expect((await act(dana, body.id, 'withdraw')).status).toBe(403);
    expect((await act(rita, body.id, 'withdraw')).status).toBe(200);
    expect(((await requestsOn(dana, offer)) as [Json])[0]).toMatchObject({
      status: 'withdrawn',
      direction: 'received',
    });
    expect(((await requestsOn(rita, seat)) as [Json])[0]).toMatchObject({
      status: 'withdrawn',
      direction: 'sent',
    });
    expect((await notificationsOf(dana)).map((n) => n.kind)).toEqual(['cancelled', 'request']);
    expect((await act(rita, body.id, 'withdraw')).status).toBe(200);
    expect((await act(dana, body.id, 'accept')).status).toBe(409);
  });

  it('can ask again after a decline or a withdrawal', async () => {
    const { dana, rita, offer, seat } = await pair();
    const first = await send(rita, seat, offer);
    await act(dana, first.body.id, 'decline');
    const second = await send(rita, seat, offer);
    expect(second.body.id).not.toBe(first.body.id);
    expect(second.body.status).toBe('waiting');
    await act(rita, second.body.id, 'withdraw');
    const third = await send(dana, offer, seat);
    expect(third.status).toBe(200);
    expect((await requestsOn(dana, offer)).length).toBe(3);
  });

  it('says so when the other person already asked you', async () => {
    const { dana, rita, offer, seat } = await pair();
    await send(rita, seat, offer);
    const res = await send(dana, offer, seat);
    expect(res.status).toBe(409);
    expect(res.body.message).toBe('Rita R. already asked you. Accept their request instead.');
  });

  it('keeps strangers out, and ids that are not requests', async () => {
    const { dana, offer, seat, rita } = await pair();
    const { body } = await send(rita, seat, offer);
    const eve = await rider('Eve', 'Other');
    for (const action of ['accept', 'decline', 'withdraw', 'cancel']) {
      expect((await act(eve, body.id, action)).status, action).toBe(404);
      expect((await act(dana, 'not-an-id', action)).status, action).toBe(404);
      expect((await act(dana, '00000000-0000-4000-8000-000000000000', action)).status).toBe(404);
    }
    expect((await eve.as('GET', `/rides/${offer.id}/requests`)).status).toBe(404);
    expect((await eve.as('GET', `/rides/${offer.id}/people`)).status).toBe(404);
  });

  it('needs Prime to accept', async () => {
    const { dana, rita, offer, seat } = await pair();
    const { body } = await send(rita, seat, offer);
    await db.execute(sql`truncate entitlements`);
    expect((await act(dana, body.id, 'accept')).status).toBe(402);
    expect((await rideOf(dana, offer)).seatsLeft).toBe(3);
  });
});

describe('closing requests by itself', () => {
  it('closes the others when the last seat goes, and both sides read it correctly', async () => {
    const dana = await driver();
    const offer = await post(dana, offerTrip(1));
    const first = await rider('Ann', 'One');
    const second = await rider('Bea', 'Two');
    const third = await rider('Cy', 'Three');
    const seatA = await post(first, seatTrip());
    const seatB = await post(second, seatTrip());
    const seatC = await post(third, seatTrip());
    const a = await send(first, seatA, offer);
    const b = await send(second, seatB, offer);
    // Dana also offered a seat to the third, who has not answered.
    const c = await send(dana, offer, seatC);

    expect((await act(dana, a.body.id, 'accept')).status).toBe(200);
    expect((await rideOf(dana, offer)).seatsLeft).toBe(0);

    const byId = async (person: Person, ride: Json) =>
      Object.fromEntries((await requestsOn(person, ride)).map((r) => [r.id, r]));
    // Dana's car filled up: she sees her own side, "ride full".
    const forDana = await byId(dana, offer);
    expect(forDana[b.body.id]).toMatchObject({
      direction: 'received',
      status: 'declined',
      reason: 'ride_full',
    });
    expect(forDana[c.body.id]).toMatchObject({
      direction: 'sent',
      status: 'withdrawn',
      reason: 'ride_full',
    });
    // Riders see the opposite side of it.
    expect((await byId(second, seatB))[b.body.id]).toMatchObject({
      direction: 'sent',
      status: 'declined',
      reason: 'ride_full',
    });
    expect((await byId(third, seatC))[c.body.id]).toMatchObject({
      direction: 'received',
      status: 'withdrawn',
      reason: 'ride_full',
    });
    // The two others are told; the driver and the winner are not told twice.
    expect((await notificationsOf(second))[0]).toMatchObject({
      kind: 'declined',
      rideId: seatB.id,
    });
    expect((await notificationsOf(third))[0]).toMatchObject({ kind: 'declined', rideId: seatC.id });
    expect((await act(dana, b.body.id, 'accept')).status).toBe(409);
    expect((await act(third, c.body.id, 'accept')).status).toBe(409);
    expect((await rideOf(dana, offer)).seatsLeft).toBe(0);
  });

  it('closes the rider’s other requests once a driver is confirmed, without telling a driver why', async () => {
    const one = await driver('Una', 'First');
    const two = await driver('Dev', 'Second');
    const three = await driver('Dot', 'Third');
    const rita = await rider();
    const offerOne = await post(one, offerTrip());
    const offerTwo = await post(two, offerTrip());
    const offerThree = await post(three, offerTrip());
    const seat = await post(rita, seatTrip());
    const toOne = await send(rita, seat, offerOne);
    const toTwo = await send(rita, seat, offerTwo);
    // The third driver offered a seat to Rita.
    const fromThree = await send(three, offerThree, seat);

    expect((await act(one, toOne.body.id, 'accept')).status).toBe(200);
    expect((await rideOf(rita, seat)).seatsLeft).toBe(0);

    const mine = Object.fromEntries((await requestsOn(rita, seat)).map((r) => [r.id, r]));
    // Rita found another driver: her side says so.
    expect(mine[toTwo.body.id]).toMatchObject({
      direction: 'sent',
      status: 'withdrawn',
      reason: 'found_ride',
    });
    expect(mine[fromThree.body.id]).toMatchObject({
      direction: 'received',
      status: 'declined',
      reason: 'found_ride',
    });
    // The drivers get no reason. "You have a ride already" would read wrongly to them.
    const forTwo = ((await requestsOn(two, offerTwo)) as [Json])[0]!;
    expect(forTwo).toMatchObject({ direction: 'received', status: 'withdrawn' });
    expect(forTwo.reason).toBeUndefined();
    const forThree = ((await requestsOn(three, offerThree)) as [Json])[0]!;
    expect(forThree).toMatchObject({ direction: 'sent', status: 'declined' });
    expect(forThree.reason).toBeUndefined();
    expect((await notificationsOf(two))[0]).toMatchObject({
      kind: 'declined',
      rideId: offerTwo.id,
    });
    // Rita cannot take a second driver, and the other driver's seat is still free.
    expect((await act(rita, fromThree.body.id, 'accept')).status).toBe(409);
    expect((await rideOf(two, offerTwo)).seatsLeft).toBe(3);
    expect(await matches(rita, seat)).toEqual([]);
  });
});

describe('cancelling', () => {
  async function accepted(seats = 3) {
    const set = await pair(seats);
    const { body } = await send(set.rita, set.seat, set.offer);
    await act(set.dana, body.id, 'accept');
    return { ...set, id: body.id as string };
  }

  it('lets the rider give up a seat: the driver’s seat comes back and the rider’s request is open', async () => {
    const { dana, rita, offer, seat, id } = await accepted();
    expect((await act(rita, id, 'cancel')).status).toBe(200);
    expect(((await requestsOn(rita, seat)) as [Json])[0]).toMatchObject({
      status: 'cancelled',
      cancelledBy: 'you',
    });
    expect(((await requestsOn(dana, offer)) as [Json])[0]).toMatchObject({
      status: 'cancelled',
      cancelledBy: 'them',
    });
    expect((await rideOf(dana, offer)).seatsLeft).toBe(3);
    const open = await rideOf(rita, seat);
    expect(open.seatsLeft).toBe(1);
    expect(open.priceCents).toBeNull();
    expect((await notificationsOf(dana))[0]).toMatchObject({ kind: 'cancelled', rideId: offer.id });
    expect(await matches(rita, seat)).toHaveLength(1);
    expect(await peopleOn(dana, offer)).toEqual([]);
    // Cancelling again is fine, and a free seat cannot be cancelled twice by the other person.
    expect((await act(rita, id, 'cancel')).status).toBe(200);
    expect((await act(dana, id, 'cancel')).status).toBe(409);
  });

  it('lets the driver remove a rider', async () => {
    const { dana, rita, offer, seat, id } = await accepted();
    expect((await act(dana, id, 'cancel')).status).toBe(200);
    expect(((await requestsOn(dana, offer)) as [Json])[0]).toMatchObject({
      status: 'cancelled',
      cancelledBy: 'you',
    });
    expect(((await requestsOn(rita, seat)) as [Json])[0]).toMatchObject({
      status: 'cancelled',
      cancelledBy: 'them',
    });
    expect((await rideOf(rita, seat)).seatsLeft).toBe(1);
    expect((await notificationsOf(rita))[0]).toMatchObject({ kind: 'cancelled', rideId: seat.id });
  });

  it('refuses a seat that is not confirmed, and after the ride has left', async () => {
    const { dana, rita, offer, seat } = await pair();
    const { body } = await send(rita, seat, offer);
    expect((await act(rita, body.id, 'cancel')).status).toBe(409);
    await act(dana, body.id, 'accept');
    await db
      .update(rides)
      .set({ departAt: new Date(START - 60_000) })
      .where(eq(rides.id, offer.id));
    const res = await act(rita, body.id, 'cancel');
    expect(res.status).toBe(409);
    expect(res.body.message).toContain('already left');
    expect((await rideOf(dana, offer)).seatsLeft).toBe(2);
  });

  it('cancelling a ride tells everyone and frees them', async () => {
    const dana = await driver();
    const offer = await post(dana, offerTrip());
    const seated = await rider('Sia', 'Seated');
    const waiting = await rider('Wes', 'Waiting');
    const seatA = await post(seated, seatTrip());
    const seatB = await post(waiting, seatTrip());
    const a = await send(seated, seatA, offer);
    await act(dana, a.body.id, 'accept');
    const b = await send(waiting, seatB, offer);
    expect(((await dana.as('GET', `/rides/${offer.id}/affected`)).body as Json).people).toBe(2);

    expect((await dana.as('DELETE', `/rides/${offer.id}`)).status).toBe(200);

    const [rowA] = await db.select().from(rideRequests).where(eq(rideRequests.id, a.body.id));
    const [rowB] = await db.select().from(rideRequests).where(eq(rideRequests.id, b.body.id));
    expect(rowA).toMatchObject({ status: 'cancelled', cancelledBy: 'driver' });
    expect(rowB).toMatchObject({ status: 'expired' });
    expect(((await requestsOn(seated, seatA)) as [Json])[0]).toMatchObject({
      status: 'cancelled',
      cancelledBy: 'them',
    });
    expect(((await requestsOn(waiting, seatB)) as [Json])[0]).toMatchObject({ status: 'expired' });
    // The seated rider is free to find another ride.
    expect((await rideOf(seated, seatA)).seatsLeft).toBe(1);
    expect((await rideOf(seated, seatA)).priceCents).toBeNull();
    expect((await notificationsOf(seated))[0]).toMatchObject({
      kind: 'cancelled',
      rideId: seatA.id,
    });
    expect((await notificationsOf(waiting))[0]).toMatchObject({
      kind: 'cancelled',
      rideId: seatB.id,
    });
    // The ride is gone for its driver.
    expect((await dana.as('GET', `/rides/${offer.id}/requests`)).status).toBe(404);
  });

  it('frees the driver’s seat when a seated rider cancels their ride', async () => {
    const { dana, rita, offer, seat, id } = await accepted();
    expect((await rita.as('DELETE', `/rides/${seat.id}`)).status).toBe(200);
    expect((await rideOf(dana, offer)).seatsLeft).toBe(3);
    expect(((await requestsOn(dana, offer)) as [Json])[0]).toMatchObject({
      id,
      status: 'cancelled',
      cancelledBy: 'them',
    });
    expect((await notificationsOf(dana))[0]).toMatchObject({ kind: 'cancelled', rideId: offer.id });
  });

  it('refuses to cancel a ride that has left with someone confirmed', async () => {
    const { dana, offer } = await accepted();
    await db
      .update(rides)
      .set({ departAt: new Date(START - 60_000) })
      .where(eq(rides.id, offer.id));
    const res = await dana.as('DELETE', `/rides/${offer.id}`);
    expect(res.status).toBe(409);
    expect((await rideOf(dana, offer)).status).toBe('upcoming');
  });
});

describe('changing a ride', () => {
  const edit = (person: Person, ride: Json, patch: object) =>
    person.as('PATCH', `/rides/${ride.id}`, patch);

  it('tells people with a waiting request, and refuses once someone is confirmed', async () => {
    const { dana, rita, offer, seat } = await pair();
    const { body } = await send(rita, seat, offer);
    // A new time that still fits: 5 minutes after the rider's.
    const res = await edit(dana, offer, { departAt: later(DRIVER_AT + 5) });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const told = await notificationsOf(rita);
    expect(told[0]).toMatchObject({ kind: 'changed', rideId: seat.id });
    expect(told[0]!.message).toContain('Dana D.');
    expect(JSON.stringify(told)).not.toContain('Place 0 0');
    expect(((await requestsOn(rita, seat)) as [Json])[0]).toMatchObject({ status: 'waiting' });

    await act(dana, body.id, 'accept');
    const refused = await edit(dana, offer, { departAt: later(DRIVER_AT + 6) });
    expect(refused.status).toBe(409);
    expect(refused.body.message).toContain('cannot be changed');
    const seatEdit = await edit(rita, seat, { departAt: later(DRIVER_AT + 12) });
    expect(seatEdit.status).toBe(409);
  });

  it('closes the request when the trips no longer fit', async () => {
    const { dana, rita, offer, seat } = await pair();
    await send(rita, seat, offer);
    // Leaves 3 hours later: the driver no longer passes within 30 minutes of the rider.
    const res = await edit(dana, offer, { departAt: later(DRIVER_AT + 180) });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(((await requestsOn(rita, seat)) as [Json])[0]).toMatchObject({ status: 'expired' });
    expect(((await requestsOn(dana, offer)) as [Json])[0]).toMatchObject({ status: 'expired' });
    const [told] = await notificationsOf(rita);
    expect(told).toMatchObject({ kind: 'changed', rideId: seat.id });
  });

  it('closes waiting requests when a ride changes kind', async () => {
    const { dana, rita, offer, seat } = await pair();
    await send(rita, seat, offer);
    const res = await edit(rita, seat, { kind: 'offer', poolType: 'car' });
    // Rita has no car, so this is refused and nothing changes.
    expect(res.status).toBe(409);
    expect(((await requestsOn(dana, offer)) as [Json])[0]).toMatchObject({ status: 'waiting' });
    await rita.as('PATCH', '/users/me/details', { vehicles: { car: vehicle, bike: null } });
    const ok = await edit(rita, seat, { kind: 'offer', poolType: 'car', seats: 2 });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(((await requestsOn(dana, offer)) as [Json])[0]).toMatchObject({ status: 'expired' });
  });
});

describe('who sees what', () => {
  it('shows a plate and phone only after acceptance, and the phone only when shared', async () => {
    const { dana, rita, offer, seat } = await pair();
    const { body } = await send(rita, seat, offer);
    const whole = async () =>
      JSON.stringify([
        await requestsOn(rita, seat),
        await requestsOn(dana, offer),
        await peopleOn(rita, seat),
        await peopleOn(dana, offer),
        await notificationsOf(rita),
        await notificationsOf(dana),
      ]);
    // Waiting: nothing private, anywhere.
    expect(await peopleOn(rita, seat)).toEqual([]);
    for (const secret of [vehicle.plate, 'Honda', dana.phone, rita.phone]) {
      expect(await whole(), secret).not.toContain(secret);
    }

    await act(dana, body.id, 'accept');
    // Only people lists show a car, and only to the rider.
    const [forRider] = (await peopleOn(rita, seat)) as [Json];
    expect(forRider).toMatchObject({
      requestId: body.id,
      match: { id: offer.id, personId: dana.id },
      vehicle: { model: 'Honda Civic', plate: '7ABC123', state: 'CA', color: 'blue' },
      canRate: false,
    });
    expect(forRider.phone).toBeUndefined();
    const [forDriver] = (await peopleOn(dana, offer)) as [Json];
    expect(forDriver.vehicle).toBeUndefined();
    expect(forDriver.phone).toBeUndefined();
    // Requests, even accepted, never carry a plate or a phone.
    const list = JSON.stringify([await requestsOn(rita, seat), await requestsOn(dana, offer)]);
    expect(list).not.toContain(vehicle.plate);
    expect(list).not.toContain(dana.phone);
    expect(list).not.toContain(rita.phone);

    // Sharing is a choice, per person, and only while the ride is ahead.
    await dana.as('PATCH', '/users/me/details', { showPhone: true });
    expect(((await peopleOn(rita, seat)) as [Json])[0]!.phone).toBe(dana.phone);
    expect(((await peopleOn(dana, offer)) as [Json])[0]!.phone).toBeUndefined();
    await db.update(rides).set({ status: 'completed' }).where(eq(rides.id, seat.id));
    expect(((await peopleOn(rita, seat)) as [Json])[0]!.phone).toBeUndefined();
  });

  it('never gives a rider the driver’s exact start or end, and never gives a driver the rider’s', async () => {
    const { dana, rita, offer, seat } = await pair();
    const { body } = await send(rita, seat, offer);
    await act(dana, body.id, 'accept');
    const driverStart = at(0);
    const driverEnd = at(22);
    const riderStart = at(5, 1);
    const riderEnd = at(15, 1);

    const forRider = [
      await requestsOn(rita, seat),
      await peopleOn(rita, seat),
      await notificationsOf(rita),
      await matches(rita, seat),
    ];
    for (const point of [driverStart, driverEnd]) expect(contains(forRider, point)).toBe(false);
    for (const place of ['Place 0 0', 'Place 22 0']) {
      expect(JSON.stringify(forRider)).not.toContain(place);
    }
    // They do get the open line and rough ends.
    const [request] = (await requestsOn(rita, seat)) as [Json];
    expect(request.match.from).toMatchObject({ name: '', area: true });
    expect(request.match.to).toMatchObject({ name: '', area: true });
    expect(request.match.route.length).toBeGreaterThan(10);
    // The pickup is still exact: it is on the open line, near the rider.
    expect(distanceM(request.match.pickup, at(5))).toBeLessThan(60);

    const forDriver = [
      await requestsOn(dana, offer),
      await peopleOn(dana, offer),
      await notificationsOf(dana),
      await matches(dana, offer),
    ];
    for (const point of [riderStart, riderEnd]) expect(contains(forDriver, point)).toBe(false);
    for (const place of ['Place 5 1', 'Place 15 1']) {
      expect(JSON.stringify(forDriver)).not.toContain(place);
    }
    const [seen] = (await requestsOn(dana, offer)) as [Json];
    expect(seen.match.from).toBeUndefined();
    expect(seen.match.route).toBeUndefined();
  });

  it('gives each person only their own notifications, and marks them read', async () => {
    const { dana, rita, offer, seat } = await pair();
    await send(rita, seat, offer);
    expect(await notificationsOf(rita)).toEqual([]);
    expect((await notificationsOf(dana)).every((n) => !n.read)).toBe(true);
    expect((await dana.as('POST', '/notifications/read')).status).toBe(200);
    expect((await notificationsOf(dana)).every((n) => n.read)).toBe(true);
    const [row] = await db.select().from(notifications).where(eq(notifications.userId, dana.id));
    expect(row!.readAt).not.toBeNull();
  });
});

describe('at the same time', () => {
  it('never sells more seats than exist', async () => {
    const dana = await driver();
    const offer = await post(dana, offerTrip(2));
    const sent: string[] = [];
    for (let i = 0; i < 6; i += 1) {
      const person = await rider(`Rider${i}`, 'Many');
      const seat = await post(person, seatTrip());
      sent.push((await send(person, seat, offer)).body.id);
    }
    const results = await Promise.all(sent.map((id) => act(dana, id, 'accept')));
    expect(results.map((r) => r.status).sort(), JSON.stringify(results.map((r) => r.body))).toEqual(
      [200, 200, 409, 409, 409, 409],
    );
    const accepted = await db
      .select()
      .from(rideRequests)
      .where(eq(rideRequests.status, 'accepted'));
    expect(accepted).toHaveLength(2);
    expect((await rideOf(dana, offer)).seatsLeft).toBe(0);
    const closed = await db
      .select()
      .from(rideRequests)
      .where(eq(rideRequests.closeReason, 'ride_full'));
    expect(closed).toHaveLength(4);
  });

  it('never gives a rider two drivers', async () => {
    const rita = await rider();
    const seat = await post(rita, seatTrip());
    const drivers: Person[] = [];
    const ids: string[] = [];
    for (let i = 0; i < 4; i += 1) {
      const d = await driver(`Driver${i}`, 'Many');
      const offer = await post(d, offerTrip());
      drivers.push(d);
      ids.push((await send(rita, seat, offer)).body.id);
    }
    const results = await Promise.all(drivers.map((d, i) => act(d, ids[i]!, 'accept')));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    const accepted = await db
      .select()
      .from(rideRequests)
      .where(eq(rideRequests.status, 'accepted'));
    expect(accepted).toHaveLength(1);
    expect((await rideOf(rita, seat)).seatsLeft).toBe(0);
    // Exactly one driver lost a seat.
    const left = await db
      .select({ left: rides.seatsLeft })
      .from(rides)
      .where(eq(rides.kind, 'offer'));
    expect(left.filter((r) => r.left === 2)).toHaveLength(1);
    expect(left.filter((r) => r.left === 3)).toHaveLength(3);
  });

  it('settles an answer and a withdrawal that arrive together', async () => {
    for (let round = 0; round < 5; round += 1) {
      await emptyTables(db);
      const { dana, rita, offer, seat } = await pair();
      const { body } = await send(rita, seat, offer);
      const [accept, withdraw] = await Promise.all([
        act(dana, body.id, 'accept'),
        act(rita, body.id, 'withdraw'),
      ]);
      const [row] = await db.select().from(rideRequests);
      expect([accept.status, withdraw.status].sort()).toEqual([200, 409]);
      // Both people agree, and the seats match what they agreed.
      expect(row!.status).toBe(accept.status === 200 ? 'accepted' : 'withdrawn');
      expect((await rideOf(dana, offer)).seatsLeft).toBe(accept.status === 200 ? 2 : 3);
      expect((await rideOf(rita, seat)).seatsLeft).toBe(accept.status === 200 ? 0 : 1);
    }
  });

  it('keeps one request when each side asks the other at once', async () => {
    for (let round = 0; round < 5; round += 1) {
      await emptyTables(db);
      const { dana, rita, offer, seat } = await pair();
      const [fromRider, fromDriver] = await Promise.all([
        send(rita, seat, offer),
        send(dana, offer, seat),
      ]);
      const open = await db.select().from(rideRequests);
      expect(open).toHaveLength(1);
      expect([fromRider.status, fromDriver.status]).toContain(200);
      for (const res of [fromRider, fromDriver]) {
        expect([200, 409]).toContain(res.status);
        if (res.status === 200) expect(res.body.id).toBe(open[0]!.id);
      }
    }
  });

  it('settles two people answering each other’s requests at once', async () => {
    // The driver offered one rider a seat while another rider asked: both answered at once.
    const dana = await driver();
    const offer = await post(dana, offerTrip(1));
    const ann = await rider('Ann', 'Asked');
    const bea = await rider('Bea', 'Offered');
    const seatA = await post(ann, seatTrip());
    const seatB = await post(bea, seatTrip());
    const asked = await send(ann, seatA, offer);
    const offered = await send(dana, offer, seatB);
    const [first, second] = await Promise.all([
      act(dana, asked.body.id, 'accept'),
      act(bea, offered.body.id, 'accept'),
    ]);
    expect([first.status, second.status].sort()).toEqual([200, 409]);
    const accepted = await db
      .select()
      .from(rideRequests)
      .where(eq(rideRequests.status, 'accepted'));
    expect(accepted).toHaveLength(1);
    expect((await rideOf(dana, offer)).seatsLeft).toBe(0);
  });
});

describe('when people leave', () => {
  it('ends upcoming requests quietly when someone is blocked, and never says why', async () => {
    const dana = await driver();
    const offer = await post(dana, offerTrip());
    const seated = await rider('Sia', 'Seated');
    const waiting = await rider('Wes', 'Waiting');
    const seatA = await post(seated, seatTrip());
    const seatB = await post(waiting, seatTrip());
    const a = await send(seated, seatA, offer);
    await act(dana, a.body.id, 'accept');
    await send(waiting, seatB, offer);

    await dana.as('POST', '/blocks', { id: seated.id });
    await dana.as('POST', '/blocks', { id: waiting.id });

    const rows = await db.select().from(rideRequests);
    expect(rows.map((r) => r.status).sort()).toEqual(['cancelled', 'expired']);
    expect((await rideOf(dana, offer)).seatsLeft).toBe(3);
    expect((await rideOf(seated, seatA)).seatsLeft).toBe(1);
    // The one who lost a seat is told it was cancelled, the waiting one is told nothing.
    const [told] = await notificationsOf(seated);
    expect(told).toMatchObject({ kind: 'cancelled', rideId: seatA.id });
    expect(JSON.stringify(told)).not.toMatch(/block/i);
    expect((await notificationsOf(waiting)).map((n) => n.kind)).toEqual([]);
    // Requests with a blocked person are hidden.
    expect(await requestsOn(dana, offer)).toEqual([]);
    expect(await requestsOn(waiting, seatB)).toEqual([]);
    // Repeating the block does nothing more: accepted, then cancelled, and no third.
    const count = async () => (await notificationsOf(seated)).length;
    expect(await count()).toBe(2);
    await dana.as('POST', '/blocks', { id: seated.id });
    expect(await count()).toBe(2);
  });

  it('keeps a seat when someone is blocked during a ride that has started', async () => {
    const { dana, rita, offer, seat } = await pair();
    const { body } = await send(rita, seat, offer);
    await act(dana, body.id, 'accept');
    await db
      .update(rides)
      .set({ startedAt: new Date(START) })
      .where(eq(rides.id, offer.id));
    await db
      .update(rides)
      .set({ startedAt: new Date(START) })
      .where(eq(rides.id, seat.id));
    await dana.as('POST', '/blocks', { id: rita.id });
    const [row] = await db.select().from(rideRequests);
    expect(row!.status).toBe('accepted');
    // The rider still has the driver's details for the emergency text.
    expect(await peopleOn(rita, seat)).toHaveLength(1);
  });

  it('frees co-riders when an account is deleted, and refuses during a ride', async () => {
    const { dana, rita, offer, seat } = await pair();
    const { body } = await send(rita, seat, offer);
    await act(dana, body.id, 'accept');
    await db
      .update(rides)
      .set({ startedAt: new Date(START) })
      .where(eq(rides.id, offer.id));
    const refused = await dana.as('DELETE', '/users/me');
    expect(refused.status).toBe(409);
    expect(refused.body.message).toContain('middle of a ride');
    expect((await db.select().from(users).where(eq(users.id, dana.id)))[0]!.deletedAt).toBeNull();

    await db.update(rides).set({ startedAt: null }).where(eq(rides.id, offer.id));
    expect((await dana.as('DELETE', '/users/me')).status).toBe(200);
    expect((await rideOf(rita, seat)).seatsLeft).toBe(1);
    expect((await notificationsOf(rita))[0]).toMatchObject({ kind: 'cancelled', rideId: seat.id });
    expect(await requestsOn(rita, seat)).toEqual([]);
    expect(await db.select().from(notifications).where(eq(notifications.userId, dana.id))).toEqual(
      [],
    );
  });

  it('keeps a vehicle while a rider is confirmed on it', async () => {
    const { dana, rita, offer, seat } = await pair();
    const { body } = await send(rita, seat, offer);
    expect(
      (await dana.as('PATCH', '/users/me/details', { vehicles: { car: null, bike: null } })).status,
    ).toBe(200);
    await dana.as('PATCH', '/users/me/details', { vehicles: { car: vehicle, bike: null } });
    await act(dana, body.id, 'accept');
    const res = await dana.as('PATCH', '/users/me/details', {
      vehicles: { car: null, bike: null },
    });
    expect(res.status).toBe(409);
    expect(res.body.message).toContain('Cancel that ride first');
    await act(dana, body.id, 'cancel');
    expect(
      (await dana.as('PATCH', '/users/me/details', { vehicles: { car: null, bike: null } })).status,
    ).toBe(200);
  });

  it('counts the people a cancel would affect', async () => {
    const { dana, rita, offer, seat } = await pair();
    expect(((await dana.as('GET', `/rides/${offer.id}/affected`)).body as Json).people).toBe(0);
    const { body } = await send(rita, seat, offer);
    expect(((await dana.as('GET', `/rides/${offer.id}/affected`)).body as Json).people).toBe(1);
    await act(dana, body.id, 'decline');
    expect(((await dana.as('GET', `/rides/${offer.id}/affected`)).body as Json).people).toBe(0);
    expect((await rita.as('GET', `/rides/${offer.id}/affected`)).status).toBe(404);
  });
});

describe('one row, two views', () => {
  it('has a database rule for one open request per pair and one driver per seat request', async () => {
    const { dana, rita, offer, seat } = await pair();
    const { body } = await send(rita, seat, offer);
    const values = {
      offerRideId: offer.id,
      seekRideId: seat.id,
      sentBy: 'driver' as const,
      pickup: { name: '', latitude: 0, longitude: 0, alongM: 0, at: '2026-12-22T00:00:00Z' },
      drop: { name: '', latitude: 0, longitude: 0, alongM: 0, at: '2026-12-22T00:00:00Z' },
    };
    await expect(db.insert(rideRequests).values(values)).rejects.toThrow();
    await act(dana, body.id, 'accept');
    // A second driver for the same seat request is refused by the database itself.
    const other = await post(await driver('Dee', 'Other'), offerTrip());
    await expect(
      db.insert(rideRequests).values({ ...values, offerRideId: other.id, status: 'accepted' }),
    ).rejects.toThrow();
    const rows = await db
      .select()
      .from(rideRequests)
      .where(and(eq(rideRequests.seekRideId, seat.id), eq(rideRequests.status, 'accepted')));
    expect(rows).toHaveLength(1);
  });
});
