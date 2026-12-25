import { eq } from 'drizzle-orm';
import { expect, vi } from 'vitest';
import type { AppDependencies, KarpoolApp } from '../src/app.ts';
import { createApp } from '../src/app.ts';
import { createServer } from 'node:http';
import { attachSocket, type SocketOptions, type SocketServer } from '../src/modules/chat/socket.ts';
import type { AddressInfo } from 'node:net';
import { rides, users } from '../src/db/schema.ts';
import { distanceM, pathLengthM, type Point } from '../src/lib/geo.ts';
import { createTokens } from '../src/modules/auth/tokens.ts';
import { createPrimeService } from '../src/modules/prime/service.ts';
import type { RoutingProvider } from '../src/providers/routing/index.ts';
import { dependencies, testConfig, testDatabase } from './helpers.ts';

/** People, rides and a clock for the ride-day tests. Roads are straight lines, driven at 10 m/s. */
// Any, so that reading `list[0].field` in a test is not a type error.
export type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

export const CODE = '4321';
export const START = Date.parse('2026-12-22T12:00:00Z');
/** The driver leaves two hours after the clock starts. Everything else is told relative to it. */
export const DRIVER_AT = 120;

export const straight: RoutingProvider = {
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

// A north-south road along one meridian, so distances are easy to read.
const KM_LAT = 1 / 111.19;
const KM_LON = 1 / (111.19 * Math.cos((37.4 * Math.PI) / 180));
export const at = (km: number, east = 0) => ({
  id: `at-${km}-${east}`,
  name: `Place ${km} ${east}`,
  address: 'Sunnyvale, CA',
  latitude: 37.3 + km * KM_LAT,
  longitude: -122 + east * KM_LON,
});

export const vehicle = {
  model: 'Honda Civic',
  plate: '7ABC123',
  state: 'CA',
  fuel: 'gas',
  color: 'blue',
};

export interface Trip {
  kind: 'offer' | 'request';
  from: ReturnType<typeof at>;
  to: ReturnType<typeof at>;
  minutes?: number;
  seats?: number;
}
export const offerTrip = (seats = 3): Trip => ({ kind: 'offer', from: at(0), to: at(22), seats });
/** A rider who gets in 5 km along the road, 1 km to its east, and out 15 km along. */
export const seatTrip = (): Trip => ({
  kind: 'request',
  from: at(5, 1),
  to: at(15, 1),
  minutes: DRIVER_AT + 10,
});

export function scenario(extra: Partial<AppDependencies> = {}) {
  const db = testDatabase().orm;
  let time = START;
  const now = () => new Date(time);
  const later = (minutes: number) => new Date(START + minutes * 60_000).toISOString();
  let app: KarpoolApp;
  let server: ReturnType<typeof createServer>;
  let socket: SocketServer;
  let base = '';
  let phones = 0;

  async function open(
    routing: RoutingProvider = straight,
    socketOptions: Partial<Pick<SocketOptions, 'authWaitMs' | 'pingMs'>> = {},
  ) {
    app = createApp(
      dependencies({
        now,
        routing,
        config: { ...testConfig, DEV_OTP_CODE: CODE },
        ...extra,
      }),
    );
    server = createServer(app);
    socket = attachSocket(server, { ...app.locals.realtime, now, ...socketOptions });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }
  const close = async () => {
    await socket.close();
    await new Promise<void>((done) => void server.close(() => done()));
  };

  async function call(method: string, path: string, body?: object, token?: string) {
    const res = await fetch(base + path, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: (await res.json()) as any }; // eslint-disable-line @typescript-eslint/no-explicit-any
  }

  async function signIn(first: string, last: string, prime = true) {
    const phone = `+141555504${String(10 + (phones++ % 80)).padStart(2, '0')}`;
    await call('POST', '/auth/otp/send', { phone });
    const { body } = await call('POST', '/auth/otp/verify', { phone, code: CODE });
    const token = body.token as string;
    await db.update(users).set({ firstName: first, lastName: last }).where(eq(users.phone, phone));
    const [user] = await db.select().from(users).where(eq(users.phone, phone));
    if (prime) await createPrimeService(db, now).grant(user!.id, 'prime-4', 'support');
    // The clock moves by days in these tests, so each call carries a token that is fresh at that moment.
    const sessionId = JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString()).sid;
    const tokens = createTokens(testConfig.JWT_SECRET, 15, now);
    const as = async (method: string, path: string, data?: object) =>
      call(method, path, data, await tokens.signAccess({ userId: user!.id, sessionId }));
    return { id: user!.id, phone, token, as };
  }
  type Person = Awaited<ReturnType<typeof signIn>>;

  async function driver(first = 'Dana', last = 'Driver') {
    const person = await signIn(first, last);
    await person.as('PATCH', '/users/me/details', { vehicles: { car: vehicle, bike: null } });
    return person;
  }
  const rider = (first = 'Rita', last = 'Rider') => signIn(first, last);

  async function post(person: Person, trip: Trip): Promise<Json> {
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
    return res.body;
  }

  /** A driver and a rider whose trip fits, with the seat already confirmed. */
  async function confirmed(seats = 3) {
    const dana = await driver();
    const rita = await rider();
    const offer = await post(dana, offerTrip(seats));
    const seat = await post(rita, seatTrip());
    const sent = await rita.as('POST', '/ride-requests', { rideId: seat.id, matchId: offer.id });
    expect(sent.status).toBe(200);
    const accepted = await dana.as('POST', `/ride-requests/${sent.body.id}/accept`);
    expect(accepted.status).toBe(200);
    return { dana, rita, offer, seat, requestId: sent.body.id as string };
  }

  const rideRow = async (id: string) => {
    const [row] = await db.select().from(rides).where(eq(rides.id, id));
    return row;
  };
  const notificationsOf = async (person: Person) =>
    (await person.as('GET', '/notifications')).body as Json[];
  const job = (name: keyof KarpoolApp['locals']['jobs']) => app.locals.jobs[name]();

  return {
    db,
    now,
    later,
    open,
    close,
    call,
    signIn,
    driver,
    rider,
    post,
    confirmed,
    rideRow,
    notificationsOf,
    job,
    jobs: () => app.locals.jobs,
    realtime: () => app.locals.realtime,
    baseUrl: () => base,
    socketUrl: () => `${base.replace('http', 'ws')}/ws`,
    openSockets: () => socket.open(),
    setTime: (ms: number) => {
      time = ms;
    },
    /** Moves the clock to `minutes` after the start of the test. */
    goto: (minutes: number) => {
      time = START + minutes * 60_000;
    },
    reset: () => {
      time = START;
    },
  };
}

export type Scenario = ReturnType<typeof scenario>;
export { vi };
