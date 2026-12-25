import { and, eq, isNotNull } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { commuteRoutes, rideRequests, rides } from '../src/db/schema.ts';
import type { RoutingProvider } from '../src/providers/routing/index.ts';
import { emptyTables, testDatabase } from './helpers.ts';
import { at, offerTrip, scenario, straight, vehicle, type Json } from './scenario.ts';

vi.setConfig({ testTimeout: 60_000 });

let broken = false;
const maybeBroken: RoutingProvider = {
  async routes(stops) {
    if (broken) throw new Error('The map service is not answering.');
    return straight.routes(stops);
  },
};
const s = scenario();
const { db } = s;

beforeAll(() => s.open(maybeBroken));
beforeEach(async () => {
  s.reset();
  broken = false;
  await emptyTables(db);
});
afterAll(async () => {
  await s.close();
  await testDatabase().close();
});

const ALL = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const commute = (over: Json = {}) => ({
  home: at(0),
  office: at(20),
  leaveHome: '08:00',
  leaveOffice: '17:30',
  days: ALL,
  seats: 3,
  timeZone: 'America/Los_Angeles',
  ...over,
});
type Person = Awaited<ReturnType<typeof s.driver>>;

/** A driver with a car, and a commute role, ready to save a commute. */
async function commuter(role: 'driver' | 'rider' = 'driver', first = 'Dana') {
  const person =
    role === 'driver' ? await s.driver(first, 'Driver') : await s.rider(first, 'Rider');
  expect((await person.as('PATCH', '/users/me', { commuteRole: role })).status).toBe(200);
  return person;
}
const daily = (person: Person) =>
  db
    .select()
    .from(rides)
    .where(and(eq(rides.userId, person.id), isNotNull(rides.commuteDate)))
    .orderBy(rides.departAt);
const upcoming = async (person: Person) =>
  (await person.as('GET', '/rides?status=upcoming')).body as Json[];
const save = (person: Person, over: Json = {}) => person.as('POST', '/commutes', commute(over));

describe('posting daily rides', () => {
  it('posts a driver’s rides for the next 7 days at once, when the commute is saved', async () => {
    const dana = await commuter();
    expect((await save(dana)).status).toBe(200);
    const rows = await daily(dana);
    // Tuesday the 22nd to Monday the 28th, two a day.
    expect(rows).toHaveLength(14);
    expect(rows[0]).toMatchObject({
      kind: 'offer',
      poolType: 'car',
      commuteDate: '2026-12-22',
      commuteLeg: 'morning',
      seats: 3,
      seatsLeft: 3,
      status: 'upcoming',
      edited: false,
    });
    // 08:00 in California in December is 16:00 UTC.
    expect(rows[0]!.departAt.toISOString()).toBe('2026-12-22T16:00:00.000Z');
    expect(rows[1]).toMatchObject({ commuteLeg: 'evening' });
    expect(rows[1]!.departAt.toISOString()).toBe('2026-12-23T01:30:00.000Z');
    expect(rows[0]!.priceCents).toBeGreaterThanOrEqual(100);
    // The app sees them straight away, with a real road.
    const listed = await upcoming(dana);
    expect(listed).toHaveLength(14);
    expect(listed[0]!.route.length).toBeGreaterThan(5);
    expect(listed[0]!.from.name).toBe('Place 0 0');
    expect(listed[0]!.to.name).toBe('Place 20 0');
  });

  it('posts a rider’s daily rides as seat requests by car, with 1 seat and no price', async () => {
    const rita = await commuter('rider', 'Rita');
    await save(rita);
    const rows = await daily(rita);
    expect(rows).toHaveLength(14);
    for (const row of rows) {
      expect(row).toMatchObject({ kind: 'request', poolType: 'car', seats: 1, seatsLeft: 1 });
      expect(row.priceCents).toBeNull();
    }
  });

  it('running the job again, or saving the same commute again, changes nothing', async () => {
    const dana = await commuter();
    await save(dana);
    const before = await daily(dana);
    expect(await s.job('post-commutes')).toEqual({ people: 1, added: 0, removed: 0 });
    expect(await s.job('post-commutes')).toEqual({ people: 1, added: 0, removed: 0 });
    await save(dana);
    expect((await daily(dana)).map((r) => r.id)).toEqual(before.map((r) => r.id));
  });

  it('follows the chosen days and the morning and evening switches', async () => {
    const dana = await commuter();
    await save(dana, { days: ['mon', 'wed'] });
    expect((await daily(dana)).map((r) => `${r.commuteDate} ${r.commuteLeg}`)).toEqual([
      '2026-12-23 morning',
      '2026-12-23 evening',
      '2026-12-28 morning',
      '2026-12-28 evening',
    ]);
    await save(dana, { days: ALL, morningOn: false });
    const evenings = await daily(dana);
    expect(evenings).toHaveLength(7);
    expect(evenings.every((r) => r.commuteLeg === 'evening')).toBe(true);
    await save(dana, { morningOn: false, eveningOn: false });
    expect(await daily(dana)).toHaveLength(0);
    await save(dana, { morningOn: true, eveningOn: true });
    expect(await daily(dana)).toHaveLength(14);
  });

  it('posts the next day as time passes, and leaves the others as they are', async () => {
    const dana = await commuter();
    await save(dana);
    const before = (await daily(dana)).map((r) => r.id);
    // A day later, in the evening: the 29th joins, and today's morning ride has gone.
    s.goto(24 * 60);
    expect(await s.job('post-commutes')).toEqual({ people: 1, added: 2, removed: 0 });
    const after = await daily(dana);
    expect(after).toHaveLength(16);
    expect(after.slice(0, 14).map((r) => r.id)).toEqual(before);
    expect(after.at(-1)!.commuteDate).toBe('2026-12-29');
  });

  it('reuses the road: it is fetched once for each direction', async () => {
    const dana = await commuter();
    await save(dana);
    const [first] = await db.select().from(commuteRoutes).where(eq(commuteRoutes.leg, 'morning'));
    expect(first).toBeDefined();
    await save(dana);
    await s.job('post-commutes');
    const roads = await db.select().from(commuteRoutes);
    expect(roads).toHaveLength(2);
    expect(roads.find((r) => r.leg === 'morning')!.createdAt).toEqual(first!.createdAt);
    // Moving the office makes a new road for that direction.
    await save(dana, { office: at(25) });
    const moved = await db.select().from(commuteRoutes).where(eq(commuteRoutes.leg, 'morning'));
    expect(moved).toHaveLength(1);
    expect(moved[0]!.key).not.toBe(first!.key);
    expect(moved[0]!.distanceM).toBeGreaterThan(first!.distanceM);
  });
});

describe('changing and cancelling daily rides', () => {
  it('a ride you cancelled does not come back', async () => {
    const dana = await commuter();
    await save(dana);
    const one = (await upcoming(dana))[0]!;
    expect((await dana.as('DELETE', `/rides/${one.id}`)).status).toBe(200);
    expect(await s.job('post-commutes')).toEqual({ people: 1, added: 0, removed: 0 });
    await save(dana);
    expect(await upcoming(dana)).toHaveLength(13);
    expect((await upcoming(dana)).some((r) => r.id === one.id)).toBe(false);
    const [cancelled] = await db.select().from(rides).where(eq(rides.id, one.id));
    expect(cancelled!.status).toBe('cancelled');
  });

  it('changing the commute replaces rides nobody asked about, but not one you edited', async () => {
    const dana = await commuter();
    await save(dana);
    const [first, second] = (await upcoming(dana)) as [Json, Json];
    expect((await dana.as('PATCH', `/rides/${first.id}`, { seats: 2 })).status).toBe(200);
    await save(dana, { leaveHome: '09:00' });
    const rows = await daily(dana);
    expect(rows).toHaveLength(14);
    const edited = rows.find((r) => r.id === first.id)!;
    expect(edited.departAt.toISOString()).toBe('2026-12-22T16:00:00.000Z');
    expect(edited.seats).toBe(2);
    // The others moved to the new time, with new ids.
    expect(rows.find((r) => r.id === second.id)).toBeDefined();
    const moved = rows.filter((r) => r.commuteLeg === 'morning' && r.id !== first.id);
    expect(moved.every((r) => r.departAt.getUTCHours() === 17)).toBe(true);
  });

  it('keeps a ride someone has asked about, and moves the rest', async () => {
    const dana = await commuter();
    const rita = await commuter('rider', 'Rita');
    await save(dana);
    await save(rita, {
      home: at(5, 1),
      office: at(15, 1),
      leaveHome: '08:10',
      leaveOffice: '17:40',
    });
    const offer = (await upcoming(dana))[0];
    const seat = (await upcoming(rita))[0];
    const sent = await rita.as('POST', '/ride-requests', { rideId: seat.id, matchId: offer.id });
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);

    await save(dana, { leaveHome: '09:00' });
    const rows = await daily(dana);
    const kept = rows.find((r) => r.id === offer.id)!;
    expect(kept.departAt.toISOString()).toBe('2026-12-22T16:00:00.000Z');
    expect((await db.select().from(rideRequests))[0]!.status).toBe('waiting');
    expect(rows).toHaveLength(14);
    // Once the request is closed, the next change brings it into line.
    await rita.as('POST', `/ride-requests/${sent.body.id}/withdraw`);
    await save(dana, { leaveHome: '09:00' });
    const after = await daily(dana);
    expect(
      after
        .find((r) => r.commuteDate === '2026-12-22' && r.commuteLeg === 'morning')!
        .departAt.toISOString(),
    ).toBe('2026-12-22T17:00:00.000Z');
  });

  it('does not post over a ride you posted yourself within 30 minutes', async () => {
    const dana = await commuter();
    // 08:15 on the 23rd in California.
    await s.post(dana, { ...offerTrip(), minutes: 28 * 60 + 15 });
    await save(dana);
    const rows = await daily(dana);
    expect(rows).toHaveLength(13);
    expect(rows.some((r) => r.commuteDate === '2026-12-23' && r.commuteLeg === 'morning')).toBe(
      false,
    );
  });
});

describe('who gets daily rides', () => {
  it('needs Prime, and posts as soon as the next run sees it', async () => {
    const dana = await s.signIn('Dana', 'Driver', false);
    await dana.as('PATCH', '/users/me/details', { vehicles: { car: vehicle, bike: null } });
    await dana.as('PATCH', '/users/me', { commuteRole: 'driver' });
    expect((await save(dana)).status).toBe(200);
    expect(await daily(dana)).toHaveLength(0);
    const { createPrimeService } = await import('../src/modules/prime/service.ts');
    await createPrimeService(db, s.now).grant(dana.id, 'prime-4', 'support');
    expect(await s.job('post-commutes')).toMatchObject({ added: 14 });
  });

  it('a driver needs a vehicle: adding one posts at once, removing it takes them away', async () => {
    const dana = await s.signIn('Dana', 'Driver');
    await dana.as('PATCH', '/users/me', { commuteRole: 'driver' });
    await save(dana);
    expect(await daily(dana)).toHaveLength(0);
    await dana.as('PATCH', '/users/me/details', { vehicles: { car: vehicle, bike: null } });
    expect(await daily(dana)).toHaveLength(14);
    await dana.as('PATCH', '/users/me/details', { vehicles: { car: null, bike: null } });
    expect(await daily(dana)).toHaveLength(0);
  });

  it('changing role swaps the rides: offers become seat requests', async () => {
    const dana = await commuter();
    await save(dana);
    expect((await daily(dana))[0]!.kind).toBe('offer');
    await dana.as('PATCH', '/users/me', { commuteRole: 'rider' });
    const rows = await daily(dana);
    expect(rows).toHaveLength(14);
    expect(rows.every((r) => r.kind === 'request' && r.seats === 1)).toBe(true);
  });

  it('nobody without a commute or a role gets any', async () => {
    const noRole = await s.driver('Nora', 'NoRole');
    await save(noRole);
    expect(await daily(noRole)).toHaveLength(0);
    const none = await commuter();
    expect(await daily(none)).toHaveLength(0);
    expect(await s.job('post-commutes')).toMatchObject({ added: 0 });
  });
});

describe('time zones and clock changes', () => {
  async function firstDeparture(zone: string, over: Json = {}) {
    const person = await commuter('driver', 'Zed');
    await save(person, { timeZone: zone, ...over });
    return (await daily(person)).map((r) => r.departAt.toISOString());
  }

  it('posts 08:00 at the right moment in four US zones, in winter', async () => {
    s.setTime(Date.parse('2027-01-04T05:00:00Z'));
    const hours = async (zone: string) => (await firstDeparture(zone))[0]!;
    // Monday 4 January. Each zone is a different distance behind UTC.
    expect(await hours('America/Los_Angeles')).toBe('2027-01-04T16:00:00.000Z');
    expect(await hours('America/Denver')).toBe('2027-01-04T15:00:00.000Z');
    expect(await hours('America/Chicago')).toBe('2027-01-04T14:00:00.000Z');
    expect(await hours('America/New_York')).toBe('2027-01-04T13:00:00.000Z');
  });

  it('does not move in Arizona between winter and summer', async () => {
    s.setTime(Date.parse('2027-07-05T05:00:00Z'));
    expect((await firstDeparture('America/Phoenix'))[0]).toBe('2027-07-05T15:00:00.000Z');
    s.setTime(Date.parse('2027-07-05T05:00:00Z'));
    expect((await firstDeparture('America/New_York'))[0]).toBe('2027-07-05T12:00:00.000Z');
  });

  it('is right across the day clocks go forward, in New York', async () => {
    // Friday 12 March, evening in New York. The week runs over Sunday the 14th.
    s.setTime(Date.parse('2027-03-12T20:00:00Z'));
    const times = await firstDeparture('America/New_York');
    expect(times.slice(0, 6)).toEqual([
      '2027-03-12T22:30:00.000Z', // Friday evening, 17:30 EST
      '2027-03-13T13:00:00.000Z', // Saturday morning, 08:00 EST
      '2027-03-13T22:30:00.000Z',
      '2027-03-14T12:00:00.000Z', // Sunday morning, 08:00 EDT: one hour earlier in UTC
      '2027-03-14T21:30:00.000Z', // 17:30 EDT
      '2027-03-15T12:00:00.000Z',
    ]);
  });

  it('is right across the day clocks go back, in New York', async () => {
    s.setTime(Date.parse('2027-11-05T20:00:00Z'));
    const times = await firstDeparture('America/New_York');
    expect(times.slice(0, 6)).toEqual([
      '2027-11-05T21:30:00.000Z', // Friday evening, 17:30 EDT
      '2027-11-06T12:00:00.000Z', // Saturday, 08:00 EDT
      '2027-11-06T21:30:00.000Z',
      '2027-11-07T13:00:00.000Z', // Sunday, 08:00 EST: one hour later in UTC
      '2027-11-07T22:30:00.000Z',
      '2027-11-08T13:00:00.000Z',
    ]);
  });

  it('puts a time that does not exist that day just after the gap', async () => {
    s.setTime(Date.parse('2027-03-13T12:00:00Z'));
    const times = await firstDeparture('America/New_York', {
      leaveHome: '02:30',
      eveningOn: false,
      days: ['sun'],
    });
    expect(times).toEqual(['2027-03-14T07:30:00.000Z']);
  });

  it('uses the commute’s own zone for the day, not UTC', async () => {
    // 00:00 UTC on Wednesday is still 16:00 on Tuesday in California.
    s.setTime(Date.parse('2026-12-23T00:00:00Z'));
    const times = await firstDeparture('America/Los_Angeles', { days: ['tue'] });
    // Only Tuesday's evening is still ahead (17:30 PST = 01:30 UTC), and next Tuesday is 8 days away.
    expect(times).toEqual(['2026-12-23T01:30:00.000Z']);
  });
});

describe('when the map service fails', () => {
  it('never posts a ride with an invented road, and posts it once the service is back', async () => {
    const dana = await commuter();
    broken = true;
    // The save itself works: the rides come later.
    expect((await save(dana)).status).toBe(200);
    expect(await daily(dana)).toHaveLength(0);
    expect(await db.select().from(commuteRoutes)).toHaveLength(0);
    expect(await s.job('post-commutes')).toEqual({ people: 1, added: 0, removed: 0 });
    broken = false;
    expect(await s.job('post-commutes')).toEqual({ people: 1, added: 14, removed: 0 });
    for (const ride of await daily(dana)) {
      expect(ride.line.length).toBeGreaterThan(2);
    }
  });

  it('leaves rides already posted alone', async () => {
    const dana = await commuter();
    await save(dana);
    const before = (await daily(dana)).map((r) => r.id);
    await db.delete(commuteRoutes);
    broken = true;
    expect(await s.job('post-commutes')).toEqual({ people: 1, added: 0, removed: 0 });
    expect((await daily(dana)).map((r) => r.id)).toEqual(before);
  });
});
