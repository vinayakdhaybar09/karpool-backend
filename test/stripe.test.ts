import { createHmac } from 'node:crypto';
import { count, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfigError, loadConfig } from '../src/config.ts';
import { entitlements, paymentCustomers, payments, webhookEvents } from '../src/db/schema.ts';
import { createStripePayments } from '../src/providers/payments/stripe.ts';
import { emptyTables, testDatabase } from './helpers.ts';
import { scenario } from './scenario.ts';

vi.setConfig({ testTimeout: 60_000 });

const SECRET = 'whsec_test_secret_for_the_fake';

/** A stand-in for Stripe's web API: it remembers sessions and answers the three calls we make. */
function fakeStripe() {
  const sessions = new Map<
    string,
    {
      id: string;
      payment_status: string;
      amount_subtotal: number;
      total_details: { amount_tax: number };
    }
  >();
  const calls: { method: string; path: string; body: URLSearchParams }[] = [];
  let customers = 0;
  let fail = false;
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    const body = new URLSearchParams(String(init?.body ?? ''));
    calls.push({ method, path: url.pathname, body });
    if (fail) return json({ error: { message: 'Stripe is down' } }, 500);
    if (url.pathname === '/v1/customers') return json({ id: `cus_${++customers}` });
    if (url.pathname === '/v1/checkout/sessions' && method === 'POST') {
      const id = `cs_test_${sessions.size + 1}`;
      sessions.set(id, {
        id,
        payment_status: 'unpaid',
        amount_subtotal: Number(body.get('line_items[0][price_data][unit_amount]')),
        total_details: { amount_tax: 0 },
      });
      return json({ id, url: `https://checkout.stripe.test/${id}` });
    }
    const found = /^\/v1\/checkout\/sessions\/(.+)$/.exec(url.pathname);
    if (found && sessions.has(found[1]!)) return json(sessions.get(found[1]!));
    return json({ error: { message: 'No such thing' } }, 404);
  }) as typeof fetch;

  return {
    fetcher,
    calls,
    sessions,
    customers: () => customers,
    breakDown: (value: boolean) => (fail = value),
    finish(id: string, tax = 0, status = 'paid') {
      const session = sessions.get(id)!;
      session.payment_status = status;
      session.total_details.amount_tax = tax;
    },
  };
}

let clock = () => new Date();
const stripe = fakeStripe();
const provider = (tax = false) =>
  createStripePayments({
    secretKey: 'sk_test_fake',
    webhookSecret: SECRET,
    tax,
    now: () => clock(),
    fetch: stripe.fetcher,
  });

const s = scenario({ payments: provider() });
const { db } = s;
clock = s.now;

beforeAll(() => s.open());
beforeEach(async () => {
  s.reset();
  stripe.sessions.clear();
  stripe.calls.length = 0;
  stripe.breakDown(false);
  await emptyTables(db);
});
afterAll(async () => {
  await s.close();
  await testDatabase().close();
});

type Person = Awaited<ReturnType<typeof s.signIn>>;

async function checkout(person: Person, planId = 'prime-4') {
  const res = await person.as('POST', '/subscriptions/checkout', { planId });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  const id = String(res.body.url).split('/').pop()!;
  return { url: res.body.url as string, id };
}

/** A message from Stripe, signed the way Stripe signs it. */
function message(
  type: string,
  session: { id: string; payment_status?: string; amount_subtotal?: number; tax?: number },
  options: { id?: string; secret?: string; at?: number; header?: string | null } = {},
) {
  const raw = JSON.stringify({
    id: options.id ?? `evt_${Math.random().toString(36).slice(2)}`,
    type,
    data: {
      object: {
        id: session.id,
        payment_status: session.payment_status ?? 'paid',
        amount_subtotal: session.amount_subtotal ?? 1000,
        total_details: { amount_tax: session.tax ?? 0 },
      },
    },
  });
  const t = options.at ?? Math.floor(s.now().getTime() / 1000);
  const v1 = createHmac('sha256', options.secret ?? SECRET)
    .update(`${t}.${raw}`)
    .digest('hex');
  const header = options.header === undefined ? `t=${t},v1=${v1}` : options.header;
  return { raw, header };
}
const send = (m: { raw: string; header: string | null }) =>
  fetch(`${s.baseUrl()}/webhooks/stripe`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(m.header ? { 'stripe-signature': m.header } : {}),
    },
    body: m.raw,
  });
const endsAt = async (person: Person) =>
  (await person.as('GET', '/subscriptions/me')).body.subscription?.endsAt as string | undefined;
const grants = async (person: Person) =>
  (await db.select({ n: count() }).from(entitlements).where(eq(entitlements.userId, person.id)))[0]!
    .n;

describe('opening a checkout', () => {
  it('sends our price, asks for the billing address and returns to our page', async () => {
    const rita = await s.signIn('Rita', 'Rider', false);
    const { url } = await checkout(rita);
    expect(url).toMatch(/^https:\/\/checkout\.stripe\.test\/cs_test_/);
    const call = stripe.calls.find((c) => c.path === '/v1/checkout/sessions')!;
    expect(call.body.get('mode')).toBe('payment');
    expect(call.body.get('line_items[0][price_data][unit_amount]')).toBe('1000');
    expect(call.body.get('line_items[0][price_data][currency]')).toBe('usd');
    expect(call.body.get('billing_address_collection')).toBe('required');
    expect(call.body.get('success_url')).toContain(
      '/checkout/done?session_id={CHECKOUT_SESSION_ID}',
    );
    expect(call.body.get('cancel_url')).toContain('/checkout/done?status=closed');
    // Tax is off until it is set up in the Stripe dashboard.
    expect(call.body.get('automatic_tax[enabled]')).toBeNull();
    const [row] = await db.select().from(payments).where(eq(payments.userId, rita.id));
    expect(row).toMatchObject({ provider: 'stripe', status: 'pending', providerRef: 'cs_test_1' });
  });

  it('makes one Stripe customer for a person and reuses it', async () => {
    const rita = await s.signIn('Rita', 'Rider', false);
    await checkout(rita);
    await checkout(rita, 'prime-12');
    expect(stripe.calls.filter((c) => c.path === '/v1/customers')).toHaveLength(1);
    const customer = `cus_${stripe.customers()}`;
    const rows = await db
      .select()
      .from(paymentCustomers)
      .where(eq(paymentCustomers.userId, rita.id));
    expect(rows).toHaveLength(1);
    const sessionCalls = stripe.calls.filter((c) => c.path === '/v1/checkout/sessions');
    expect(sessionCalls.map((c) => c.body.get('customer'))).toEqual([customer, customer]);
    // The customer holds nothing about the person but an id of ours.
    const made = stripe.calls.find((c) => c.path === '/v1/customers')!;
    expect([...made.body.keys()]).toEqual(['metadata[user_id]']);
  });

  it('asks Stripe Tax to add tax, on top of our price, when it is switched on', async () => {
    const taxed = scenario({ payments: provider(true) });
    clock = taxed.now;
    await taxed.open();
    try {
      await emptyTables(db);
      const rita = await taxed.signIn('Rita', 'Rider', false);
      const res = await rita.as('POST', '/subscriptions/checkout', { planId: 'prime-4' });
      expect(res.status).toBe(200);
      const call = stripe.calls.filter((c) => c.path === '/v1/checkout/sessions').at(-1)!;
      expect(call.body.get('automatic_tax[enabled]')).toBe('true');
      expect(call.body.get('line_items[0][price_data][tax_behavior]')).toBe('exclusive');
      expect(call.body.get('line_items[0][price_data][product_data][tax_code]')).toMatch(/^txcd_/);
      expect(call.body.get('customer_update[address]')).toBe('auto');
    } finally {
      await taxed.close();
      clock = s.now;
    }
  });

  it('says so, and leaves nothing open, when Stripe cannot be reached', async () => {
    const rita = await s.signIn('Rita', 'Rider', false);
    stripe.breakDown(true);
    const res = await rita.as('POST', '/subscriptions/checkout', { planId: 'prime-4' });
    expect(res.status).toBe(502);
    const rows = await db.select().from(payments).where(eq(payments.userId, rita.id));
    expect(rows.map((r) => r.status)).toEqual(['void']);
  });
});

describe('the return page asks Stripe', () => {
  it('grants Prime when Stripe says paid, before any webhook', async () => {
    const rita = await s.signIn('Rita', 'Rider', false);
    const { id } = await checkout(rita);
    stripe.finish(id);
    const page = await fetch(`${s.baseUrl()}/checkout/done?session_id=${id}`);
    expect(await page.text()).toContain('Payment received');
    expect(await endsAt(rita)).toBeTruthy();
    // Coming back again, or the webhook after it, grants nothing more.
    await fetch(`${s.baseUrl()}/checkout/done?session_id=${id}`);
    await send(message('checkout.session.completed', { id }));
    expect(await grants(rita)).toBe(1);
  });

  it('grants nothing while Stripe says unpaid, and says it is still being confirmed', async () => {
    const rita = await s.signIn('Rita', 'Rider', false);
    const { id } = await checkout(rita);
    const page = await fetch(`${s.baseUrl()}/checkout/done?session_id=${id}`);
    expect(await page.text()).toContain('Confirming your payment');
    expect(await endsAt(rita)).toBeUndefined();
  });

  it('does not fail when Stripe cannot be asked, and a made-up id shows a closed page', async () => {
    const rita = await s.signIn('Rita', 'Rider', false);
    const { id } = await checkout(rita);
    stripe.breakDown(true);
    const page = await fetch(`${s.baseUrl()}/checkout/done?session_id=${id}`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('Confirming your payment');
    const unknown = await fetch(`${s.baseUrl()}/checkout/done?session_id=cs_test_nope`);
    expect(await unknown.text()).toContain('This checkout is closed');
  });

  it('a closed browser tab (cancel address) grants nothing', async () => {
    const rita = await s.signIn('Rita', 'Rider', false);
    await checkout(rita);
    const page = await fetch(`${s.baseUrl()}/checkout/done?status=closed`);
    expect(await page.text()).toContain('This checkout is closed');
    expect(await endsAt(rita)).toBeUndefined();
  });
});

describe('the webhook', () => {
  it('grants Prime when a paid checkout is reported', async () => {
    const rita = await s.signIn('Rita', 'Rider', false);
    const { id } = await checkout(rita);
    const res = await send(message('checkout.session.completed', { id }));
    expect(res.status).toBe(200);
    expect(await endsAt(rita)).toBeTruthy();
    const [event] = await db.select().from(webhookEvents);
    expect(event).toMatchObject({
      provider: 'stripe',
      type: 'checkout.session.completed',
      status: 'processed',
    });
  });

  it('grants once when the same message arrives twice, or at the same moment', async () => {
    const rita = await s.signIn('Rita', 'Rider', false);
    const { id } = await checkout(rita);
    const once = message('checkout.session.completed', { id }, { id: 'evt_same' });
    expect((await send(once)).status).toBe(200);
    expect((await send(once)).status).toBe(200);
    expect(await grants(rita)).toBe(1);

    const sam = await s.signIn('Sam', 'Rider', false);
    const second = await checkout(sam);
    const together = message(
      'checkout.session.completed',
      { id: second.id },
      { id: 'evt_together' },
    );
    const answers = await Promise.all([1, 2, 3, 4, 5].map(() => send(together)));
    expect(answers.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    expect(await grants(sam)).toBe(1);
    expect(
      await db.select().from(webhookEvents).where(eq(webhookEvents.id, 'evt_together')),
    ).toHaveLength(1);
  });

  it('two different messages about the same payment grant once', async () => {
    const rita = await s.signIn('Rita', 'Rider', false);
    const { id } = await checkout(rita);
    await send(message('checkout.session.completed', { id }));
    await send(message('checkout.session.async_payment_succeeded', { id }));
    expect(await grants(rita)).toBe(1);
  });

  it('waits for a bank payment that is still on its way, then grants it', async () => {
    const rita = await s.signIn('Rita', 'Rider', false);
    const { id } = await checkout(rita);
    await send(message('checkout.session.completed', { id, payment_status: 'unpaid' }));
    expect(await endsAt(rita)).toBeUndefined();
    await send(message('checkout.session.async_payment_succeeded', { id }));
    expect(await endsAt(rita)).toBeTruthy();
  });

  it('a bank payment that failed later ends the checkout, and the person can try again', async () => {
    const rita = await s.signIn('Rita', 'Rider', false);
    const { id } = await checkout(rita);
    await send(message('checkout.session.completed', { id, payment_status: 'unpaid' }));
    await send(message('checkout.session.async_payment_failed', { id, payment_status: 'unpaid' }));
    const [row] = await db.select().from(payments).where(eq(payments.userId, rita.id));
    expect(row!.status).toBe('declined');
    expect(await endsAt(rita)).toBeUndefined();
    await checkout(rita);
  });

  it('a late failure never undoes a payment that already worked', async () => {
    const rita = await s.signIn('Rita', 'Rider', false);
    const { id } = await checkout(rita);
    await send(message('checkout.session.completed', { id }));
    await send(message('checkout.session.async_payment_failed', { id, payment_status: 'unpaid' }));
    const [row] = await db.select().from(payments).where(eq(payments.userId, rita.id));
    expect(row!.status).toBe('paid');
    expect(await grants(rita)).toBe(1);
  });

  it('money taken on a checkout that a newer one replaced still becomes Prime, once', async () => {
    const rita = await s.signIn('Rita', 'Rider', false);
    const first = await checkout(rita);
    await checkout(rita);
    const [old] = await db.select().from(payments).where(eq(payments.providerRef, first.id));
    expect(old!.status).toBe('void');
    await send(message('checkout.session.completed', { id: first.id }));
    expect(await grants(rita)).toBe(1);
  });

  it('refuses a missing, wrong, tampered or old signature, and grants nothing', async () => {
    const rita = await s.signIn('Rita', 'Rider', false);
    const { id } = await checkout(rita);
    const good = message('checkout.session.completed', { id });
    const t = Math.floor(s.now().getTime() / 1000);
    const cases = [
      message('checkout.session.completed', { id }, { header: null }),
      message('checkout.session.completed', { id }, { header: 'garbage' }),
      message('checkout.session.completed', { id }, { secret: 'whsec_somebody_else' }),
      message('checkout.session.completed', { id }, { at: t - 10 * 60 }),
      message('checkout.session.completed', { id }, { at: t + 10 * 60 }),
      // The right signature on different bytes.
      { raw: good.raw.replace('1000', '1'), header: good.header },
    ];
    for (const bad of cases) expect((await send(bad)).status).toBe(400);
    expect(await endsAt(rita)).toBeUndefined();
    expect(await db.select().from(webhookEvents)).toHaveLength(0);
    // Within the five minutes it is accepted.
    expect(
      (await send(message('checkout.session.completed', { id }, { at: t - 4 * 60 }))).status,
    ).toBe(200);
  });

  it('grants nothing when the amount is not our price', async () => {
    const rita = await s.signIn('Rita', 'Rider', false);
    const { id } = await checkout(rita);
    const res = await send(message('checkout.session.completed', { id, amount_subtotal: 100 }));
    expect(res.status).toBe(200);
    expect(await endsAt(rita)).toBeUndefined();
    const [event] = await db.select().from(webhookEvents);
    expect(event!.status).toBe('rejected');
  });

  it('answers 200 for a payment it does not know, and for messages it does not use', async () => {
    expect(
      (await send(message('checkout.session.completed', { id: 'cs_test_unknown' }))).status,
    ).toBe(200);
    expect((await send(message('charge.refunded', { id: 'ch_1' }))).status).toBe(200);
    expect((await send(message('charge.dispute.created', { id: 'dp_1' }))).status).toBe(200);
    const events = await db.select().from(webhookEvents);
    expect(events.map((e) => e.status).sort()).toEqual(['ignored', 'ignored', 'rejected']);
    expect(await db.select().from(entitlements)).toHaveLength(0);
  });

  it('keeps the tax and total Stripe charged, and shows them in the transactions', async () => {
    const rita = await s.signIn('Rita', 'Rider', false);
    const { id } = await checkout(rita);
    await send(message('checkout.session.completed', { id, tax: 88 }));
    const [row] = await db.select().from(payments).where(eq(payments.userId, rita.id));
    expect(row).toMatchObject({ totalCents: 1000, taxCents: 88 });
    const list = (await rita.as('GET', '/transactions')).body as { kind: string; amount: number }[];
    expect(list.filter((t) => t.kind === 'purchase').map((t) => t.amount)).toEqual([1088]);
  });

  it('the return page can show the tax too', async () => {
    const rita = await s.signIn('Rita', 'Rider', false);
    const { id } = await checkout(rita);
    stripe.finish(id, 71);
    await fetch(`${s.baseUrl()}/checkout/done?session_id=${id}`);
    const list = (await rita.as('GET', '/transactions')).body as { amount: number }[];
    expect(list[0]!.amount).toBe(1071);
  });
});

describe('settings', () => {
  const base = {
    NODE_ENV: 'development',
    DATABASE_URL: 'postgres://u@127.0.0.1:5433/x',
    JWT_SECRET: 'a-test-secret-that-is-long-enough-to-use',
  };

  it('refuses a live key outside production', () => {
    expect(() => loadConfig({ ...base, STRIPE_SECRET_KEY: 'sk_live_abc' })).toThrow(ConfigError);
    expect(() =>
      loadConfig({ ...base, NODE_ENV: 'staging', STRIPE_SECRET_KEY: 'rk_live_abc' }),
    ).toThrow(/live key/);
    expect(() => loadConfig({ ...base, STRIPE_SECRET_KEY: 'sk_test_abc' })).not.toThrow();
  });

  it('needs a key when Stripe is the provider, and never prints it', () => {
    expect(() => loadConfig({ ...base, PAYMENT_PROVIDER: 'stripe' })).toThrow(/STRIPE_SECRET_KEY/);
    try {
      loadConfig({ ...base, STRIPE_SECRET_KEY: 'sk_live_supersecretvalue' });
    } catch (error) {
      expect((error as Error).message).not.toContain('supersecretvalue');
    }
  });

  it('uses the local provider unless told otherwise', () => {
    expect(loadConfig(base).PAYMENT_PROVIDER).toBe('local');
    expect(loadConfig(base).STRIPE_TAX).toBe(false);
  });
});
