import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { notifications, ratings, rideRequests, rides, users } from '../src/db/schema.ts';
import { emptyTables, testDatabase } from './helpers.ts';
import { offerTrip, scenario, seatTrip, type Json } from './scenario.ts';

vi.setConfig({ testTimeout: 60_000 });

const s = scenario();
const { db } = s;

beforeAll(() => s.open());
beforeEach(async () => {
  s.reset();
  await emptyTables(db);
});
afterAll(async () => {
  await s.close();
  await testDatabase().close();
});

const kinds = async (person: Parameters<typeof s.notificationsOf>[0], kind: string) =>
  (await s.notificationsOf(person)).filter((n) => n.kind === kind);
const start = (person: Awaited<ReturnType<typeof s.driver>>, ride: Json) =>
  person.as('POST', `/rides/${ride.id}/start`);
const end = (person: Awaited<ReturnType<typeof s.driver>>, ride: Json) =>
  person.as('POST', `/rides/${ride.id}/end`);
const statusOf = async (id: string) => (await s.rideRow(id))!.status;

describe('starting a ride', () => {
  it('starts the driver’s ride and every confirmed rider’s, and tells the rider once', async () => {
    const { dana, rita, offer, seat } = await s.confirmed();
    s.goto(120);
    expect((await start(dana, offer)).status).toBe(200);

    expect((await s.rideRow(offer.id))!.startedAt).toEqual(s.now());
    expect((await s.rideRow(seat.id))!.startedAt).toEqual(s.now());
    // The app reads the start time from the ride list.
    const [mine] = (await rita.as('GET', '/rides?status=upcoming')).body as Json[];
    expect(mine.startedAt).toBe(s.now().toISOString());

    const told = await kinds(rita, 'started');
    expect(told).toHaveLength(1);
    expect(told[0]).toMatchObject({ rideId: seat.id, title: 'Dana D. started the ride' });
    expect(told[0].message).toBe('Your ride to Place 15 1 is on its way.');
    // Starting again says so, and does not tell anyone twice.
    expect((await start(dana, offer)).status).toBe(409);
    expect(await kinds(rita, 'started')).toHaveLength(1);
  });

  it('only the driver can start, and only their own ride', async () => {
    const { dana, rita, offer, seat } = await s.confirmed();
    s.goto(120);
    const other = await s.driver('Eve', 'Other');
    expect((await start(rita, seat)).status).toBe(403);
    // Someone else's ride looks the same as one that does not exist.
    expect((await start(other, offer)).status).toBe(404);
    expect((await start(rita, offer)).status).toBe(404);
    expect((await s.call('POST', `/rides/${offer.id}/start`)).status).toBe(401);
    expect((await dana.as('POST', '/rides/not-an-id/start')).status).toBe(404);
    expect((await s.rideRow(offer.id))!.startedAt).toBeNull();
  });

  it('needs a confirmed rider', async () => {
    const dana = await s.driver();
    const offer = await s.post(dana, offerTrip());
    s.goto(120);
    const res = await start(dana, offer);
    expect(res.status).toBe(409);
    expect(res.body.message).toBe('Accept a rider first.');
  });

  it('works from 30 minutes before to 30 minutes after departure, no wider', async () => {
    const { dana, offer } = await s.confirmed();
    s.goto(89);
    expect((await start(dana, offer)).status).toBe(409);
    s.goto(151);
    const late = await start(dana, offer);
    expect(late.status).toBe(409);
    expect(late.body.message).toBe('You can only start close to the departure time.');
    s.goto(90);
    expect((await start(dana, offer)).status).toBe(200);
  });

  it('closes requests that are still waiting, because nobody else can join a ride that left', async () => {
    const { dana, offer } = await s.confirmed(3);
    const lena = await s.rider('Lena', 'Late');
    const seat = await s.post(lena, seatTrip());
    const sent = await lena.as('POST', '/ride-requests', { rideId: seat.id, matchId: offer.id });
    expect(sent.status).toBe(200);
    s.goto(120);
    await start(dana, offer);
    const [row] = await db.select().from(rideRequests).where(eq(rideRequests.id, sent.body.id));
    expect(row!.status).toBe('expired');
    // And nobody can accept it afterwards.
    expect((await dana.as('POST', `/ride-requests/${sent.body.id}/accept`)).status).toBe(409);
  });

  it('keeps a started ride from being cancelled or edited', async () => {
    const { dana, rita, offer, seat, requestId } = await s.confirmed();
    s.goto(120);
    await start(dana, offer);
    expect((await dana.as('DELETE', `/rides/${offer.id}`)).status).toBe(409);
    expect((await rita.as('POST', `/ride-requests/${requestId}/cancel`)).status).toBe(409);
    expect((await rita.as('DELETE', `/rides/${seat.id}`)).status).toBe(409);
  });
});

describe('ending a ride', () => {
  it('completes both rides together and asks both people to rate', async () => {
    const { dana, rita, offer, seat } = await s.confirmed();
    s.goto(120);
    await start(dana, offer);
    s.goto(150);
    expect((await end(dana, offer)).status).toBe(200);

    for (const id of [offer.id, seat.id]) {
      const row = (await s.rideRow(id))!;
      expect(row.status).toBe('completed');
      expect(row.endedAt).toEqual(s.now());
    }
    const [done] = (await dana.as('GET', '/rides?status=completed')).body as Json[];
    expect(done).toMatchObject({
      id: offer.id,
      status: 'completed',
      endedAt: s.now().toISOString(),
    });
    expect((await dana.as('GET', '/rides?status=upcoming')).body).toEqual([]);

    const forRider = await kinds(rita, 'rate');
    const forDriver = await kinds(dana, 'rate');
    expect(forRider).toHaveLength(1);
    expect(forRider[0]).toMatchObject({ rideId: seat.id, title: 'Rate your ride with Dana D.' });
    expect(forDriver).toHaveLength(1);
    expect(forDriver[0]).toMatchObject({ rideId: offer.id, title: 'Rate your ride with Rita R.' });
    // Each message names only the reader's own place.
    expect(forRider[0].message).toBe('How was your ride to Place 15 1?');
    expect(forDriver[0].message).toBe('How was your ride to Place 22 0?');
  });

  it('needs a start first, and only the driver can end', async () => {
    const { dana, rita, offer, seat } = await s.confirmed();
    s.goto(120);
    const early = await end(dana, offer);
    expect(early.status).toBe(409);
    expect(early.body.message).toBe('Start the ride first.');
    await start(dana, offer);
    expect((await end(rita, seat)).status).toBe(403);
    expect((await end(rita, offer)).status).toBe(404);
    expect((await s.call('POST', `/rides/${offer.id}/end`)).status).toBe(401);
  });

  it('refuses a second end without telling anyone twice', async () => {
    const { dana, rita, offer } = await s.confirmed();
    s.goto(120);
    await start(dana, offer);
    expect((await end(dana, offer)).status).toBe(200);
    expect((await end(dana, offer)).status).toBe(409);
    expect(await kinds(rita, 'rate')).toHaveLength(1);
  });
});

describe('closing rides nobody ended', () => {
  it('completes a ride nobody started 2 hours after departure, when someone was confirmed', async () => {
    const { dana, rita, offer, seat } = await s.confirmed();
    s.goto(239);
    expect(await s.job('close-rides')).toEqual({ closed: 0 });
    expect(await statusOf(offer.id)).toBe('upcoming');

    s.goto(240);
    expect(await s.job('close-rides')).toEqual({ closed: 1 });
    const row = (await s.rideRow(offer.id))!;
    expect(row.status).toBe('completed');
    // Closed at the time it was due, not whenever the job happened to run.
    expect(row.endedAt!.toISOString()).toBe(s.later(240));
    expect((await s.rideRow(seat.id))!.status).toBe('completed');
    expect(await kinds(rita, 'rate')).toHaveLength(1);
    expect(await kinds(dana, 'rate')).toHaveLength(1);
  });

  it('closes a started ride 2 hours after it started', async () => {
    const { dana, offer } = await s.confirmed();
    s.goto(140);
    await start(dana, offer);
    s.goto(259);
    await s.job('close-rides');
    expect(await statusOf(offer.id)).toBe('upcoming');
    s.goto(260);
    await s.job('close-rides');
    const row = (await s.rideRow(offer.id))!;
    expect(row.status).toBe('completed');
    expect(row.endedAt!.toISOString()).toBe(s.later(260));
  });

  it('a ride nobody joined did not happen', async () => {
    const dana = await s.driver();
    const offer = await s.post(dana, offerTrip());
    const lena = await s.rider('Lena', 'Late');
    const seat = await s.post(lena, seatTrip());
    const sent = await lena.as('POST', '/ride-requests', { rideId: seat.id, matchId: offer.id });
    s.goto(300);
    const result = await s.job('close-rides');
    expect(result).toEqual({ closed: 2 });
    expect(await statusOf(offer.id)).toBe('expired');
    expect(await statusOf(seat.id)).toBe('expired');
    const [row] = await db.select().from(rideRequests).where(eq(rideRequests.id, sent.body.id));
    expect(row!.status).toBe('expired');
    const [gone] = (await dana.as('GET', '/rides?status=expired')).body as Json[];
    expect(gone.id).toBe(offer.id);
    expect(await kinds(dana, 'rate')).toHaveLength(0);
  });

  it('running it twice changes nothing', async () => {
    const { dana, rita } = await s.confirmed();
    s.goto(300);
    expect(await s.job('close-rides')).toEqual({ closed: 1 });
    const before = await db.select().from(rides);
    const told = (await db.select().from(notifications)).length;
    expect(await s.job('close-rides')).toEqual({ closed: 0 });
    expect(await db.select().from(rides)).toEqual(before);
    expect(await db.select().from(notifications)).toHaveLength(told);
    expect(await kinds(dana, 'rate')).toHaveLength(1);
    expect(await kinds(rita, 'rate')).toHaveLength(1);
  });

  it('a rider’s ride with a driver follows the driver’s ride, even if it was due earlier', async () => {
    const { offer, seat } = await s.confirmed();
    // The rider's ride was due before the driver's, but they travel together.
    await db
      .update(rides)
      .set({ departAt: new Date(Date.parse(s.later(0)) + 60_000) })
      .where(eq(rides.id, seat.id));
    s.goto(190);
    expect(await s.job('close-rides')).toEqual({ closed: 0 });
    expect(await statusOf(seat.id)).toBe('upcoming');
    s.goto(240);
    expect(await s.job('close-rides')).toEqual({ closed: 1 });
    expect(await statusOf(seat.id)).toBe('completed');
    expect(await statusOf(offer.id)).toBe('completed');
  });

  it('deletes a daily ride nobody joined, so it does not fill "Rides that didn’t happen"', async () => {
    const dana = await s.driver();
    const offer = await s.post(dana, offerTrip());
    await db
      .update(rides)
      .set({ commuteDate: '2026-12-22', commuteLeg: 'morning' })
      .where(eq(rides.id, offer.id));
    s.goto(300);
    await s.job('close-rides');
    expect(await s.rideRow(offer.id)).toBeUndefined();
    expect((await dana.as('GET', '/rides?status=expired')).body).toEqual([]);
  });

  it('is safe when the driver ends the ride at the same moment', async () => {
    for (let round = 0; round < 4; round += 1) {
      s.reset();
      await emptyTables(db);
      const { dana, rita, offer } = await s.confirmed();
      s.goto(120);
      await start(dana, offer);
      s.goto(241);
      const [ended, closed] = await Promise.all([end(dana, offer), s.job('close-rides')]);
      // One of them closed it. The other found it closed, and neither failed.
      expect(ended.status === 200 || ended.status === 409).toBe(true);
      expect((ended.status === 200 ? 1 : 0) + (closed.closed ?? 0)).toBe(1);
      expect(await statusOf(offer.id)).toBe('completed');
      expect(await kinds(rita, 'rate')).toHaveLength(1);
      expect(await kinds(dana, 'rate')).toHaveLength(1);
    }
  });
});

describe('reminders', () => {
  it('sends one an hour before each person’s own departure, to both people on a confirmed ride', async () => {
    const { dana, rita, seat } = await s.confirmed();
    s.goto(59);
    expect(await s.job('reminders')).toEqual({ sent: 0 });
    // The driver leaves at 120 minutes, the rider wants to be picked up at 130.
    s.goto(60);
    expect(await s.job('reminders')).toEqual({ sent: 1 });
    expect(await kinds(dana, 'reminder')).toHaveLength(1);
    s.goto(70);
    expect(await s.job('reminders')).toEqual({ sent: 1 });
    const [told] = await kinds(rita, 'reminder');
    expect(told).toMatchObject({ rideId: seat.id, title: 'Your ride is coming up' });
    expect(told.message).toBe('Your ride to Place 15 1 leaves in about an hour.');
    // Again, and later: still one each.
    expect(await s.job('reminders')).toEqual({ sent: 0 });
    s.goto(90);
    expect(await s.job('reminders')).toEqual({ sent: 0 });
    expect(await kinds(rita, 'reminder')).toHaveLength(1);
    expect(await kinds(dana, 'reminder')).toHaveLength(1);
  });

  it('is not sent for a ride nobody is confirmed on, or one that has left', async () => {
    const dana = await s.driver();
    await s.post(dana, offerTrip());
    s.goto(90);
    expect(await s.job('reminders')).toEqual({ sent: 0 });
    const { dana: d2, offer } = await s.confirmed();
    s.goto(125);
    await start(d2, offer);
    s.goto(130);
    expect(await s.job('reminders')).toEqual({ sent: 0 });
  });
});

describe('ratings', () => {
  async function finished() {
    const trip = await s.confirmed();
    s.goto(120);
    await start(trip.dana, trip.offer);
    s.goto(150);
    await end(trip.dana, trip.offer);
    return trip;
  }
  const rate = (person: Awaited<ReturnType<typeof s.driver>>, id: string, stars: unknown) =>
    person.as('POST', `/ride-requests/${id}/rating`, { stars });

  it('both people can rate each other once the ride is over', async () => {
    const { dana, rita, offer, seat, requestId } = await finished();
    const before = (await rita.as('GET', `/rides/${seat.id}/people`)).body as Json[];
    expect(before[0]).toMatchObject({ requestId, canRate: true });
    expect(before[0].myStars).toBeUndefined();
    expect((await rate(rita, requestId, 5)).status).toBe(200);
    expect((await rate(dana, requestId, 4)).status).toBe(200);

    const mine = (await rita.as('GET', `/rides/${seat.id}/people`)).body as Json[];
    expect(mine[0]).toMatchObject({ canRate: false, myStars: 5 });
    const theirs = (await dana.as('GET', `/rides/${offer.id}/people`)).body as Json[];
    expect(theirs[0]).toMatchObject({ canRate: false, myStars: 4 });
    const rows = await db.select().from(ratings);
    expect(rows.map((r) => [r.raterId, r.rateeId, r.stars]).sort()).toEqual(
      [
        [rita.id, dana.id, 5],
        [dana.id, rita.id, 4],
      ].sort(),
    );
  });

  it('"We didn’t ride" is an answer, but not a rating', async () => {
    const { rita, seat, requestId } = await finished();
    expect((await rate(rita, requestId, null)).status).toBe(200);
    const [person] = (await rita.as('GET', `/rides/${seat.id}/people`)).body as Json[];
    expect(person).toMatchObject({ canRate: false, myStars: null });
    expect(await db.select().from(ratings).where(eq(ratings.stars, 1))).toHaveLength(0);
    const [row] = await db.select().from(ratings);
    expect(row!.stars).toBeNull();
  });

  it('the same answer twice is fine; a different one is not', async () => {
    const { rita, requestId } = await finished();
    expect((await rate(rita, requestId, 4)).status).toBe(200);
    expect((await rate(rita, requestId, 4)).status).toBe(200);
    const changed = await rate(rita, requestId, 2);
    expect(changed.status).toBe(409);
    expect(changed.body.message).toBe('You can no longer rate this ride.');
    expect(await db.select().from(ratings)).toHaveLength(1);
    // Two taps at once still make one rating.
    s.reset();
    const { rita: r2, requestId: id2 } = await finished();
    const both = await Promise.all([rate(r2, id2, 3), rate(r2, id2, 3)]);
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    expect(await db.select().from(ratings).where(eq(ratings.requestId, id2))).toHaveLength(1);
  });

  it('is refused before the ride is over and after 7 days', async () => {
    const early = await s.confirmed();
    const tooEarly = await rate(early.rita, early.requestId, 5);
    expect(tooEarly.status).toBe(409);
    expect(tooEarly.body.message).toBe('You can no longer rate this ride.');

    // Two finished rides, both ended at 150 minutes.
    s.reset();
    const a = await finished();
    s.reset();
    const b = await finished();
    s.goto(150 + 7 * 24 * 60);
    const [person] = (await a.rita.as('GET', `/rides/${a.seat.id}/people`)).body as Json[];
    expect(person.canRate).toBe(true);
    expect((await rate(a.rita, a.requestId, 5)).status).toBe(200);
    s.goto(150 + 7 * 24 * 60 + 1);
    expect((await rate(b.rita, b.requestId, 5)).status).toBe(409);
    // The window shows in the list too.
    const [closed] = (await b.rita.as('GET', `/rides/${b.seat.id}/people`)).body as Json[];
    expect(closed.canRate).toBe(false);
  });

  it('refuses a request that was cancelled, a stranger, and bad input', async () => {
    const { rita, requestId, dana } = await finished();
    const stranger = await s.rider('Sam', 'Stranger');
    expect((await rate(stranger, requestId, 5)).status).toBe(404);
    expect((await rate(rita, '00000000-0000-4000-8000-000000000000', 5)).status).toBe(404);
    expect((await rate(rita, 'nope', 5)).status).toBe(404);
    for (const bad of [0, 6, 2.5, '5', undefined]) {
      expect((await rate(rita, requestId, bad)).status).toBe(400);
    }
    expect((await s.call('POST', `/ride-requests/${requestId}/rating`, { stars: 5 })).status).toBe(
      401,
    );
    await db
      .update(rideRequests)
      .set({ status: 'cancelled' })
      .where(eq(rideRequests.id, requestId));
    expect((await rate(dana, requestId, 5)).status).toBe(409);
    expect(await db.select().from(ratings)).toHaveLength(0);
  });

  describe('what others see', () => {
    /** A driver who has finished one ride with each of the riders. */
    async function driverWith(starsFromRiders: (number | null)[]) {
      s.reset();
      const dana = await s.driver();
      const offer = await s.post(dana, offerTrip(4));
      const people = [];
      for (const [i] of starsFromRiders.entries()) {
        const person = await s.rider(`Rider${i}`, 'Test');
        const seat = await s.post(person, seatTrip());
        const sent = await person.as('POST', '/ride-requests', {
          rideId: seat.id,
          matchId: offer.id,
        });
        await dana.as('POST', `/ride-requests/${sent.body.id}/accept`);
        people.push({ person, seat, requestId: sent.body.id as string });
      }
      s.goto(120);
      await start(dana, offer);
      s.goto(150);
      await end(dana, offer);
      for (const [i, { person, requestId }] of people.entries()) {
        await rate(person, requestId, starsFromRiders[i]);
      }
      return { dana, offer, people };
    }
    const seenBy = async (viewer: Awaited<ReturnType<typeof s.rider>>, id: string) =>
      (await viewer.as('GET', `/people/${id}`)).body as Json;

    it('shows an average only from the third rating, on the profile, in matches and to the owner', async () => {
      const { dana } = await driverWith([5, 4]);
      const viewer = await s.rider('Vic', 'Viewer');
      let profile = await seenBy(viewer, dana.id);
      expect(profile).toMatchObject({ reviews: 2, completedRides: 1 });
      expect(profile.rating).toBeUndefined();
      expect(((await dana.as('GET', '/users/me')).body as Json).rating).toBeUndefined();

      const third = await driverWith([5, 4, 3]);
      profile = await seenBy(viewer, third.dana.id);
      expect(profile).toMatchObject({ rating: 4, reviews: 3 });
      const me = (await third.dana.as('GET', '/users/me')).body as Json;
      expect(me).toMatchObject({ rating: 4, reviews: 3, completedRides: 1 });

      // A later ride of theirs, shown to a rider looking for a seat.
      const next = await s.post(third.dana, { ...offerTrip(), minutes: 400 });
      const seat = await s.post(viewer, { ...seatTrip(), minutes: 410 });
      const found = (await viewer.as('GET', `/rides/${seat.id}/matches?pool=car`)).body as Json[];
      expect(found.find((m) => m.id === next.id)).toMatchObject({ rating: 4, reviews: 3 });
    });

    it('does not count "We didn’t ride", and never says who gave a rating', async () => {
      const { dana, people } = await driverWith([5, null, 4, 3]);
      const viewer = await s.rider('Vic', 'Viewer');
      const profile = await seenBy(viewer, dana.id);
      expect(profile).toMatchObject({ rating: 4, reviews: 3 });
      const text = JSON.stringify([profile, (await dana.as('GET', '/users/me')).body]);
      for (const { person } of people) {
        expect(text).not.toContain(person.id);
      }
      expect(Object.keys(profile).sort()).not.toContain('raters');
    });

    it('shows nothing about ratings from people who left', async () => {
      const { dana } = await driverWith([5, 5, 5]);
      const viewer = await s.rider('Vic', 'Viewer');
      await db.update(users).set({ deletedAt: s.now() }).where(eq(users.id, dana.id));
      expect((await viewer.as('GET', `/people/${dana.id}`)).status).toBe(404);
    });
  });
});

describe('new match alerts', () => {
  it('tells each person once a day that a ride fits theirs, however many are posted', async () => {
    const rita = await s.rider();
    const seat = await s.post(rita, seatTrip());
    const dana = await s.driver();
    const offer = await s.post(dana, offerTrip());
    // Each new ride tells the other side: the rider about the offer, and the driver about the request.
    expect(await s.job('match-alerts')).toEqual({ sent: 2 });
    const [told] = await kinds(rita, 'match');
    expect(told).toMatchObject({ rideId: seat.id, title: 'New match' });
    expect(told.message).toBe('A new ride fits your ride to Place 15 1.');
    expect((await kinds(dana, 'match'))[0]).toMatchObject({ rideId: offer.id });

    // The same run again says nothing more.
    expect(await s.job('match-alerts')).toEqual({ sent: 0 });
    // Another driver is posted: the rider already heard today, so only the new driver is told.
    const eve = await s.driver('Eve', 'Second');
    await s.post(eve, { ...offerTrip(), minutes: 125 });
    expect(await s.job('match-alerts')).toEqual({ sent: 1 });
    expect(await kinds(rita, 'match')).toHaveLength(1);
    expect(await kinds(eve, 'match')).toHaveLength(1);
  });

  it('does not tell people about rides that do not fit', async () => {
    const rita = await s.rider();
    await s.post(rita, {
      ...seatTrip(),
      from: { ...seatTrip().from, latitude: 40, longitude: -100 },
      to: { ...seatTrip().to, latitude: 40.1, longitude: -100 },
    });
    const dana = await s.driver();
    await s.post(dana, offerTrip());
    expect(await s.job('match-alerts')).toEqual({ sent: 0 });
  });
});

describe('clean-up', () => {
  it('removes what has expired and nothing else, and can be run twice', async () => {
    const rita = await s.rider();
    await rita.as('POST', '/auth/otp/send', { phone: '+14155550999' });
    const before = await s.call('GET', '/health');
    expect(before.status).toBe(200);
    s.goto(3 * 24 * 60);
    const first = await s.job('clean-up');
    expect(first.codes).toBeGreaterThanOrEqual(1);
    const second = await s.job('clean-up');
    expect(second).toEqual({
      codes: 0,
      routeOptions: 0,
      sessions: 0,
      counters: 0,
      dailyRides: 0,
      photos: 0,
    });
    // Live data is untouched: the session and the account are still there.
    expect((await rita.as('GET', '/users/me')).status).toBe(200);
  });
});

describe('a started ride with its rating, from the demo up', () => {
  it('leaves the people list with the ride while it is under way', async () => {
    const { dana, rita, offer, seat } = await s.confirmed();
    s.goto(120);
    await start(dana, offer);
    const [driver] = (await rita.as('GET', `/rides/${seat.id}/people`)).body as Json[];
    expect(driver).toMatchObject({ canRate: false });
    expect(driver.vehicle).toMatchObject({ plate: '7ABC123' });
    const [rider] = (await dana.as('GET', `/rides/${offer.id}/people`)).body as Json[];
    expect(rider.vehicle).toBeUndefined();
  });
});
