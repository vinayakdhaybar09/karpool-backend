import { and, count, eq, isNotNull } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { entitlements, payments, referralRewards, referrals, rides } from '../src/db/schema.ts';
import { createRateLimiter } from '../src/http/rate-limit.ts';
import { createPaymentService } from '../src/modules/payments/service.ts';
import { createPrimeService } from '../src/modules/prime/service.ts';
import { createReferralService } from '../src/modules/referrals/service.ts';
import { createLocalPayments } from '../src/providers/payments/local.ts';
import { emptyTables, testConfig, testDatabase } from './helpers.ts';
import { at, scenario, vehicle, type Json } from './scenario.ts';

vi.setConfig({ testTimeout: 60_000 });

const s = scenario();
const { db } = s;
const WEEK = 7 * 24 * 3_600_000;

beforeAll(() => s.open());
beforeEach(async () => {
  s.reset();
  await emptyTables(db);
});
afterAll(async () => {
  await s.close();
  await testDatabase().close();
});

type Person = Awaited<ReturnType<typeof s.signIn>>;

/** The same services the app uses, so a test can send a provider's report directly. */
function services() {
  const prime = createPrimeService(db, s.now);
  const holder: { payments?: ReturnType<typeof createPaymentService> } = {};
  const referralService = createReferralService({
    db,
    prime,
    limiter: createRateLimiter(db, s.now),
    hasPurchased: (id) => holder.payments!.hasPurchased(id),
  });
  holder.payments = createPaymentService({
    db,
    prime,
    referrals: referralService,
    provider: createLocalPayments(testConfig),
    now: s.now,
  });
  return { payments: holder.payments, referrals: referralService, prime };
}

/** Starts a checkout and returns the page address and the provider's reference. */
async function checkout(person: Person, planId = 'prime-4') {
  const res = await person.as('POST', '/subscriptions/checkout', { planId });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  const url = res.body.url as string;
  return { url, ref: url.split('/dev/pay/')[1]! };
}
const press = (url: string, button: 'pay' | 'decline') =>
  fetch(`${url}/${button}`, { method: 'POST', redirect: 'manual' });
const pay = async (person: Person, planId = 'prime-4') => {
  const { url } = await checkout(person, planId);
  const res = await press(url, 'pay');
  expect(res.status).toBe(303);
  return res;
};
const endsAt = async (person: Person) =>
  (await person.as('GET', '/subscriptions/me')).body.subscription?.endsAt as string | undefined;
const entitlementCount = async (person: Person) =>
  (await db.select({ n: count() }).from(entitlements).where(eq(entitlements.userId, person.id)))[0]!
    .n;

describe('quote', () => {
  it('is worked out on the server, before tax', async () => {
    const rita = await s.signIn('Rita', 'Rider', false);
    const res = await rita.as('POST', '/checkout/quote', { planId: 'prime-12' });
    expect(res.body).toEqual({ plan: 3600, save: 900, tax: null, total: 2700 });
  });

  it('refuses an unknown plan, a free-weeks plan, bad input and no sign-in', async () => {
    const rita = await s.signIn('Rita', 'Rider', false);
    await services().prime.grantWeeks(rita.id, 2, 'referral');
    expect((await rita.as('POST', '/checkout/quote', { planId: 'nope' })).status).toBe(404);
    expect((await rita.as('POST', '/checkout/quote', { planId: 'free-2' })).status).toBe(404);
    expect((await rita.as('POST', '/checkout/quote', {})).status).toBe(400);
    expect((await s.call('POST', '/checkout/quote', { planId: 'prime-4' })).status).toBe(401);
    // Free-weeks plans are not offered in the shop.
    const plans = (await rita.as('GET', '/subscriptions/plans')).body as Json[];
    expect(plans.map((p) => p.id)).toEqual(['prime-4', 'prime-12', 'prime-24']);
  });
});

describe('buying Prime', () => {
  it('starts only when the page reports the payment', async () => {
    const rita = await s.signIn('Rita', 'Rider', false);
    const { url } = await checkout(rita);
    const page = await fetch(url);
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain('Test payment');
    expect(html).toContain('$10.00');
    // Opening the page, or checking in, grants nothing.
    expect(await endsAt(rita)).toBeUndefined();
    expect((await rita.as('GET', '/subscriptions/me')).body.access.allowed).toBe(false);

    const res = await press(url, 'pay');
    expect(res.headers.get('location')).toBe('/checkout/done?status=paid');
    expect(await endsAt(rita)).toBe(new Date(s.now().getTime() + 4 * WEEK).toISOString());
    expect((await rita.as('GET', '/subscriptions/me')).body.access.allowed).toBe(true);

    const [row] = await db.select().from(payments).where(eq(payments.userId, rita.id));
    expect(row).toMatchObject({ status: 'paid', totalCents: 1000, taxCents: 0, provider: 'local' });
  });

  it('a second purchase starts when the first ends', async () => {
    const rita = await s.signIn('Rita', 'Rider', false);
    await pay(rita);
    const first = Date.parse((await endsAt(rita))!);
    s.goto(24 * 60);
    await pay(rita, 'prime-12');
    expect(Date.parse((await endsAt(rita))!)).toBe(first + 12 * WEEK);
  });

  it('after Prime has run out, a new purchase starts now', async () => {
    const rita = await s.signIn('Rita', 'Rider', false);
    await pay(rita);
    s.setTime(s.now().getTime() + 5 * WEEK);
    expect((await rita.as('GET', '/subscriptions/me')).body.access.allowed).toBe(false);
    await pay(rita);
    expect(Date.parse((await endsAt(rita))!)).toBe(s.now().getTime() + 4 * WEEK);
  });

  it('a declined payment grants nothing, and the person can try again', async () => {
    const rita = await s.signIn('Rita', 'Rider', false);
    const first = await checkout(rita);
    const res = await press(first.url, 'decline');
    expect(res.headers.get('location')).toBe('/checkout/done?status=declined');
    expect(await endsAt(rita)).toBeUndefined();
    expect(await entitlementCount(rita)).toBe(0);
    // The old page is closed; a new checkout works.
    expect(await (await fetch(first.url)).text()).toContain('no longer open');
    await pay(rita);
    expect(await endsAt(rita)).toBeDefined();
  });

  it('a new checkout makes the earlier unpaid one unusable', async () => {
    const rita = await s.signIn('Rita', 'Rider', false);
    const old = await checkout(rita);
    const fresh = await checkout(rita);
    expect(await (await fetch(old.url)).text()).toContain('no longer open');
    const res = await press(old.url, 'pay');
    expect(res.headers.get('location')).toBe('/checkout/done?status=closed');
    expect(await endsAt(rita)).toBeUndefined();
    expect((await press(fresh.url, 'pay')).status).toBe(303);
    expect(await entitlementCount(rita)).toBe(1);
  });

  it('checkouts started at the same moment leave one open', async () => {
    const rita = await s.signIn('Rita', 'Rider', false);
    await Promise.all([checkout(rita), checkout(rita), checkout(rita)]);
    const [{ open } = { open: 0 }] = await db
      .select({ open: count() })
      .from(payments)
      .where(and(eq(payments.userId, rita.id), eq(payments.status, 'pending')));
    expect(open).toBe(1);
  });

  it('the checkout needs a sign-in and a real plan, and the page is not found for a wrong reference', async () => {
    const rita = await s.signIn('Rita', 'Rider', false);
    expect((await s.call('POST', '/subscriptions/checkout', { planId: 'prime-4' })).status).toBe(
      401,
    );
    expect((await rita.as('POST', '/subscriptions/checkout', { planId: 'nope' })).status).toBe(404);
    expect((await rita.as('POST', '/subscriptions/checkout', { planId: 'free-1' })).status).toBe(
      404,
    );
    expect((await rita.as('POST', '/subscriptions/checkout', {})).status).toBe(400);
    const { url } = await checkout(rita);
    const wrong = `${url.split('/dev/pay/')[0]}/dev/pay/not-a-real-one`;
    expect((await fetch(wrong)).status).toBe(404);
    expect((await press(wrong, 'pay')).headers.get('location')).toBe(
      '/checkout/done?status=closed',
    );
  });

  it('the done page says to go back to the app, and shows nothing it was not given', async () => {
    const res = await fetch(`${s.baseUrl()}/checkout/done?status=<b>x</b>`);
    const text = await res.text();
    expect(res.headers.get('content-type')).toContain('text/html');
    expect(text).toContain('closed');
    expect(text).not.toContain('<b>');
  });

  it('the pages work over plain http: no upgrade to https while testing', async () => {
    const res = await fetch(`${s.baseUrl()}/checkout/done?status=paid`);
    expect(res.headers.get('content-security-policy')).not.toContain('upgrade-insecure-requests');
  });

  it('the test provider will not start in production', () => {
    expect(() => createLocalPayments({ NODE_ENV: 'production' })).toThrow(/production/);
  });
});

describe('what the provider reports', () => {
  it('the same payment reported twice grants Prime once', async () => {
    const rita = await s.signIn('Rita', 'Rider', false);
    const { ref } = await checkout(rita);
    const { payments: p } = services();
    const report = { ref, outcome: 'paid' as const, amountCents: 1000 };
    expect(await p.report(report)).toBe('granted');
    expect(await p.report(report)).toBe('already-paid');
    expect(await entitlementCount(rita)).toBe(1);
  });

  it('five reports at the same moment grant once', async () => {
    const rita = await s.signIn('Rita', 'Rider', false);
    const { ref } = await checkout(rita);
    const { payments: p } = services();
    const results = await Promise.all(
      Array.from({ length: 5 }, () => p.report({ ref, outcome: 'paid', amountCents: 1000 })),
    );
    expect(results.filter((r) => r === 'granted')).toHaveLength(1);
    expect(await entitlementCount(rita)).toBe(1);
  });

  it('money that arrives late, after a newer checkout, still becomes Prime once', async () => {
    const rita = await s.signIn('Rita', 'Rider', false);
    const old = await checkout(rita);
    await checkout(rita);
    const { payments: p } = services();
    expect(await p.report({ ref: old.ref, outcome: 'paid', amountCents: 1000 })).toBe('granted');
    expect(await p.report({ ref: old.ref, outcome: 'paid', amountCents: 1000 })).toBe(
      'already-paid',
    );
    expect(await entitlementCount(rita)).toBe(1);
  });

  it('a decline that arrives after payment changes nothing', async () => {
    const rita = await s.signIn('Rita', 'Rider', false);
    const { ref } = await checkout(rita);
    const { payments: p } = services();
    await p.report({ ref, outcome: 'paid', amountCents: 1000 });
    expect(await p.report({ ref, outcome: 'declined', amountCents: 1000 })).toBe('ignored');
    expect(await endsAt(rita)).toBeDefined();
  });

  it('a wrong amount or an unknown reference grants nothing', async () => {
    const rita = await s.signIn('Rita', 'Rider', false);
    const { ref } = await checkout(rita);
    const { payments: p } = services();
    await expect(p.report({ ref, outcome: 'paid', amountCents: 1 })).rejects.toMatchObject({
      status: 400,
    });
    await expect(
      p.report({ ref: 'unknown', outcome: 'paid', amountCents: 1000 }),
    ).rejects.toMatchObject({ status: 404 });
    expect(await entitlementCount(rita)).toBe(0);
    // The checkout is still open and can be paid.
    expect(await p.report({ ref, outcome: 'paid', amountCents: 1000 })).toBe('granted');
  });

  it('the payment and Prime are saved together: nothing is left half done', async () => {
    const rita = await s.signIn('Rita', 'Rider', false);
    const { ref } = await checkout(rita);
    const { payments: p, prime } = services();
    await expect(
      db.transaction(async (tx) => {
        await tx.update(payments).set({ status: 'paid' }).where(eq(payments.providerRef, ref));
        await prime.grant(rita.id, 'prime-4', 'purchase', tx);
        throw new Error('rolled back');
      }),
    ).rejects.toThrow('rolled back');
    const [row] = await db.select().from(payments).where(eq(payments.providerRef, ref));
    expect(row!.status).toBe('pending');
    expect(await entitlementCount(rita)).toBe(0);
    expect(await p.report({ ref, outcome: 'paid', amountCents: 1000 })).toBe('granted');
  });
});

describe('starting Prime posts daily rides', () => {
  it('a driver with a saved commute gets rides when the payment is reported', async () => {
    const dana = await s.signIn('Dana', 'Driver', false);
    await dana.as('PATCH', '/users/me/details', { vehicles: { car: vehicle, bike: null } });
    await dana.as('PATCH', '/users/me', { commuteRole: 'driver' });
    const saved = await dana.as('POST', '/commutes', {
      home: at(0),
      office: at(20),
      leaveHome: '08:00',
      leaveOffice: '17:30',
      days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'],
      seats: 3,
      timeZone: 'America/Los_Angeles',
    });
    expect(saved.status).toBe(200);
    const posted = () =>
      db
        .select({ n: count() })
        .from(rides)
        .where(and(eq(rides.userId, dana.id), isNotNull(rides.commuteDate)))
        .then((r) => r[0]!.n);
    expect(await posted()).toBe(0);
    await pay(dana);
    // Posted just after the payment is saved, so give it a moment.
    await vi.waitFor(async () => expect(await posted()).toBe(14));
  });
});

describe('transactions', () => {
  it('lists what was paid, newest first, and nothing for others', async () => {
    const rita = await s.signIn('Rita', 'Rider', false);
    const sam = await s.signIn('Sam', 'Other', false);
    expect((await rita.as('GET', '/transactions')).body).toEqual([]);
    await pay(rita);
    s.goto(60);
    await pay(rita, 'prime-12');
    const { first } = { first: await checkout(rita) };
    await press(first.url, 'decline');
    const list = (await rita.as('GET', '/transactions')).body as Json[];
    expect(list.map((t) => [t.kind, t.weeks, t.amount])).toEqual([
      ['purchase', 12, 2700],
      ['purchase', 4, 1000],
    ]);
    expect(list[0].id).toEqual(expect.any(String));
    expect((await sam.as('GET', '/transactions')).body).toEqual([]);
    expect((await s.call('GET', '/transactions')).status).toBe(401);
  });
});

describe('referrals', () => {
  const myCode = async (person: Person) =>
    (await person.as('GET', '/referrals/me')).body.code as string;
  const redeem = async (person: Person, code: string) =>
    (await person.as('POST', '/referrals/redeem', { code })).body.valid as boolean;

  it('gives each person one code, the same every time, in the shape the app expects', async () => {
    const a = await s.signIn('Ann', 'Ames', false);
    const b = await s.signIn('Ben', 'Bell', false);
    const code = await myCode(a);
    expect(code).toMatch(/^KARP[A-Z2-9]{4}$/);
    expect(await myCode(a)).toBe(code);
    expect(await myCode(b)).not.toBe(code);
    expect((await a.as('GET', '/referrals/me')).body).toEqual({
      code,
      joined: 0,
      milestones: [
        { friends: 1, weeks: 1 },
        { friends: 3, weeks: 4 },
        { friends: 5, weeks: 26 },
        { friends: 10, weeks: 52 },
      ],
    });
    expect((await s.call('GET', '/referrals/me')).status).toBe(401);
  });

  it('redeeming: unknown, own and a second different code are false; the same code is true again', async () => {
    const a = await s.signIn('Ann', 'Ames', false);
    const b = await s.signIn('Ben', 'Bell', false);
    const c = await s.signIn('Cy', 'Cole', false);
    const codeA = await myCode(a);
    const codeC = await myCode(c);
    expect(await redeem(b, 'KARPZZZZ')).toBe(false);
    expect(await redeem(a, codeA)).toBe(false);
    expect(await redeem(b, ` ${codeA.toLowerCase()} `)).toBe(true);
    expect(await redeem(b, codeA)).toBe(true);
    expect(await redeem(b, codeC)).toBe(false);
    const rows = await db.select().from(referrals).where(eq(referrals.referredId, b.id));
    expect(rows).toHaveLength(1);
    expect((await b.as('POST', '/referrals/redeem', {})).status).toBe(400);
    expect((await s.call('POST', '/referrals/redeem', { code: codeA })).status).toBe(401);
  });

  it('two people cannot refer each other', async () => {
    const a = await s.signIn('Ann', 'Ames', false);
    const b = await s.signIn('Ben', 'Bell', false);
    expect(await redeem(b, await myCode(a))).toBe(true);
    expect(await redeem(a, await myCode(b))).toBe(false);
  });

  it('cannot be redeemed after a first purchase', async () => {
    const a = await s.signIn('Ann', 'Ames', false);
    const b = await s.signIn('Ben', 'Bell', false);
    await pay(b);
    expect(await redeem(b, await myCode(a))).toBe(false);
  });

  it('counts a friend on their first purchase, not before, and pays each milestone once', async () => {
    const ann = await s.signIn('Ann', 'Ames', false);
    const code = await myCode(ann);
    const friend = await s.signIn('Fay', 'Fox', false);
    expect(await redeem(friend, code)).toBe(true);
    expect((await ann.as('GET', '/referrals/me')).body.joined).toBe(0);
    expect(await endsAt(ann)).toBeUndefined();

    await pay(friend);
    expect((await ann.as('GET', '/referrals/me')).body.joined).toBe(1);
    // One friend: one free week.
    expect(await endsAt(ann)).toBe(new Date(s.now().getTime() + WEEK).toISOString());
    // The friend buying again does not count twice.
    await pay(friend);
    expect((await ann.as('GET', '/referrals/me')).body.joined).toBe(1);
    expect(
      await db.select().from(referralRewards).where(eq(referralRewards.userId, ann.id)),
    ).toHaveLength(1);

    // The subscription is still in the shape the app reads.
    const sub = (await ann.as('GET', '/subscriptions/me')).body;
    expect(sub.subscription).toMatchObject({ planId: 'free-1', name: 'Prime', weeks: 1 });
    expect(sub.access.allowed).toBe(true);

    const list = (await ann.as('GET', '/transactions')).body as Json[];
    expect(list).toEqual([expect.objectContaining({ kind: 'free-weeks', weeks: 1, amount: null })]);
  });

  it('pays 4 more weeks at the third friend, and friends paying at once are all counted', async () => {
    const ann = await s.signIn('Ann', 'Ames', false);
    const code = await myCode(ann);
    const friends: Person[] = [];
    for (const name of ['Fay', 'Gus', 'Hal']) {
      const f = await s.signIn(name, 'Friend', false);
      expect(await redeem(f, code)).toBe(true);
      friends.push(f);
    }
    const urls = await Promise.all(friends.map((f) => checkout(f)));
    await Promise.all(urls.map((u) => press(u.url, 'pay')));
    expect((await ann.as('GET', '/referrals/me')).body.joined).toBe(3);
    const rewards = await db
      .select()
      .from(referralRewards)
      .where(eq(referralRewards.userId, ann.id))
      .orderBy(referralRewards.friends);
    expect(rewards.map((r) => [r.friends, r.weeks])).toEqual([
      [1, 1],
      [3, 4],
    ]);
    // 1 + 4 weeks, one after the other.
    expect(Date.parse((await endsAt(ann))!)).toBe(s.now().getTime() + 5 * WEEK);
  });

  it('free weeks expire like any Prime', async () => {
    const ann = await s.signIn('Ann', 'Ames', false);
    const f = await s.signIn('Fay', 'Fox', false);
    await redeem(f, await myCode(ann));
    await pay(f);
    s.setTime(s.now().getTime() + 2 * WEEK);
    const me = (await ann.as('GET', '/subscriptions/me')).body;
    expect(me.access.allowed).toBe(false);
    expect(me.subscription).toBeNull();
  });
});
