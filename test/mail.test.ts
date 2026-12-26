import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfigError, loadConfig } from '../src/config.ts';
import { createRateLimiter } from '../src/http/rate-limit.ts';
import { createGuardedMailer } from '../src/providers/mail/guarded.ts';
import { createLocalMailer } from '../src/providers/mail/local.ts';
import { createResendMailer } from '../src/providers/mail/resend.ts';
import { emptyTables, testDatabase } from './helpers.ts';
import { scenario } from './scenario.ts';

vi.setConfig({ testTimeout: 60_000 });

const KEY = 're_test_key_that_must_never_be_logged';
const mail = {
  to: 'rita.rider@example.com',
  subject: 'Your Karpool code',
  text: '4821 is your code.',
};

/** A stand-in for Resend: answers with the next status in the list, and remembers each request. */
function fakeResend(statuses: (number | 'network')[]) {
  const requests: { headers: Headers; body: Record<string, unknown> }[] = [];
  const fetcher = (async (_url: string | URL | Request, init?: RequestInit) => {
    requests.push({ headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)) });
    const next = statuses[Math.min(requests.length - 1, statuses.length - 1)]!;
    if (next === 'network') throw new TypeError('fetch failed: rita.rider@example.com');
    return new Response(
      JSON.stringify(
        next < 300
          ? { id: 'em_1' }
          : { name: 'validation_error', message: 'only to rita.rider@example.com' },
      ),
      { status: next },
    );
  }) as typeof fetch;
  const waits: number[] = [];
  const mailer = createResendMailer({
    apiKey: KEY,
    from: 'Karpool <onboarding@resend.dev>',
    fetch: fetcher,
    sleep: async (ms) => void waits.push(ms),
  });
  return { mailer, requests, waits };
}

describe('the Resend mailer', () => {
  it('sends the email in the shape Resend expects, with the key only in the header', async () => {
    const { mailer, requests } = fakeResend([200]);
    await mailer.send(mail);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.body).toEqual({
      from: 'Karpool <onboarding@resend.dev>',
      to: [mail.to],
      subject: mail.subject,
      text: mail.text,
    });
    expect(requests[0]!.headers.get('authorization')).toBe(`Bearer ${KEY}`);
    expect(requests[0]!.headers.get('idempotency-key')).toBeTruthy();
  });

  it('tries again after a server error or a lost connection, with the same idempotency key', async () => {
    const { mailer, requests, waits } = fakeResend(['network', 503, 200]);
    await mailer.send(mail);
    expect(requests).toHaveLength(3);
    expect(new Set(requests.map((r) => r.headers.get('idempotency-key'))).size).toBe(1);
    expect(waits).toEqual([500, 1500]);
  });

  it('tries again after "too fast" (429)', async () => {
    const { mailer, requests } = fakeResend([429, 200]);
    await mailer.send(mail);
    expect(requests).toHaveLength(2);
  });

  it('gives up after three tries, and says nothing about the address, code or key', async () => {
    const { mailer, requests } = fakeResend([500]);
    const error = await mailer.send(mail).catch((e: Error) => e);
    expect(requests).toHaveLength(3);
    expect(error).toBeInstanceOf(Error);
    const text = (error as Error).message;
    for (const secret of [mail.to, '4821', KEY]) expect(text).not.toContain(secret);
  });

  it('does not retry when asking again cannot help, and explains it without the address', async () => {
    for (const status of [401, 403, 422]) {
      const { mailer, requests } = fakeResend([status]);
      const error = (await mailer.send(mail).catch((e: Error) => e)) as Error;
      expect(requests).toHaveLength(1);
      expect(error.message).not.toContain('rita.rider');
    }
    const { mailer } = fakeResend([403]);
    await expect(mailer.send(mail)).rejects.toThrow(/verified domain/);
  });

  it('a lost connection error never leaks the address either', async () => {
    const { mailer } = fakeResend(['network']);
    const error = (await mailer.send(mail).catch((e: Error) => e)) as Error;
    expect(error.message).toBe('Resend could not be reached');
  });
});

describe('through the app', () => {
  const sent: string[] = [];
  const warnings: string[] = [];
  let behind = fakeResend([200]);
  const s = scenario({
    mailer: {
      send: async (m) => {
        sent.push(m.to);
        await guarded().send(m);
      },
    },
  });
  const { db } = s;
  let paused = false;
  let cap = 90;
  const guarded = () =>
    createGuardedMailer({
      mailer: behind.mailer,
      take: createRateLimiter(db, s.now).take,
      dailyCap: cap,
      paused,
      logger: { warn: (...args: unknown[]) => void warnings.push(JSON.stringify(args)) },
    });

  beforeAll(() => s.open());
  beforeEach(async () => {
    s.reset();
    await emptyTables(db);
    sent.length = 0;
    warnings.length = 0;
    behind = fakeResend([200]);
    paused = false;
    cap = 90;
  });
  afterAll(async () => {
    await s.close();
    await testDatabase().close();
  });

  const sendCode = async (person: Awaited<ReturnType<typeof s.signIn>>, email: string) =>
    person.as('POST', '/work-email/send-code', { email });

  it('sends the work-email code through Resend', async () => {
    const rita = await s.signIn('Rita', 'Rider', false);
    const res = await sendCode(rita, 'rita.rider@acme-test.example');
    expect(res.status).toBe(200);
    expect(behind.requests).toHaveLength(1);
    expect(behind.requests[0]!.body.to).toEqual(['rita.rider@acme-test.example']);
    expect(String(behind.requests[0]!.body.text)).toMatch(/^\d{4} is your code/);
  });

  it('tells the person plainly when Resend fails, and logs no address, code or key', async () => {
    behind = fakeResend([500]);
    const rita = await s.signIn('Rita', 'Rider', false);
    const res = await sendCode(rita, 'rita.rider@acme-test.example');
    expect(res.status).toBe(502);
    expect(res.body.message).toBe('We could not send the email. Try again in a minute.');
    const log = warnings.join(' ');
    expect(log).not.toContain('rita.rider');
    expect(log).not.toContain(KEY);
    expect(log).not.toMatch(/\d{4} is your code/);
  });

  it('stops for the whole day at the cap, then starts again the next day', async () => {
    cap = 2;
    const people = [
      await s.signIn('Rita', 'Rider', false),
      await s.signIn('Sam', 'Rider', false),
      await s.signIn('Tia', 'Rider', false),
    ];
    const answers: number[] = [];
    for (const [i, person] of people.entries()) {
      answers.push((await sendCode(person, `p${i}@acme-test.example`)).status);
    }
    expect(answers).toEqual([200, 200, 503]);
    expect(behind.requests).toHaveLength(2);
    s.setTime(s.now().getTime() + 25 * 3_600_000);
    const later = await sendCode(people[2]!, 'p2@acme-test.example');
    expect(later.status).toBe(200);
  });

  it('sends nothing while paused', async () => {
    paused = true;
    const rita = await s.signIn('Rita', 'Rider', false);
    const res = await sendCode(rita, 'rita.rider@acme-test.example');
    expect(res.status).toBe(503);
    expect(behind.requests).toHaveLength(0);
  });

  it('keeps the per-person limit in front of Resend', async () => {
    const rita = await s.signIn('Rita', 'Rider', false);
    let last = 200;
    for (let i = 0; i < 7; i++) {
      s.goto((i + 1) * 2);
      last = (await sendCode(rita, 'rita.rider@acme-test.example')).status;
    }
    expect(last).toBe(429);
    expect(behind.requests.length).toBeLessThanOrEqual(5);
  });
});

describe('settings', () => {
  const base = {
    NODE_ENV: 'development',
    DATABASE_URL: 'postgres://u@127.0.0.1:5433/x',
    JWT_SECRET: 'a-test-secret-that-is-long-enough-to-use',
  };

  it('prints emails in the log unless told otherwise, with no account needed', () => {
    expect(loadConfig(base)).toMatchObject({
      MAIL_PROVIDER: 'local',
      MAIL_DAILY_CAP: 90,
      MAIL_PAUSED: false,
    });
  });

  it('needs the key and the sender when Resend is the provider', () => {
    expect(() => loadConfig({ ...base, MAIL_PROVIDER: 'resend' })).toThrow(/RESEND_API_KEY/);
    expect(() => loadConfig({ ...base, MAIL_PROVIDER: 'resend', RESEND_API_KEY: 're_x' })).toThrow(
      /EMAIL_FROM/,
    );
    expect(
      loadConfig({
        ...base,
        MAIL_PROVIDER: 'resend',
        RESEND_API_KEY: 're_x',
        EMAIL_FROM: 'Karpool <onboarding@resend.dev>',
      }).MAIL_PROVIDER,
    ).toBe('resend');
  });

  it('never prints the key when something is wrong', () => {
    try {
      loadConfig({ ...base, MAIL_PROVIDER: 'resend', RESEND_API_KEY: 're_supersecretvalue' });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      expect((error as Error).message).not.toContain('supersecretvalue');
    }
  });

  it('the local mailer, which only prints, refuses to start in production', () => {
    const logger = { info: () => {} } as never;
    expect(() => createLocalMailer(logger, { NODE_ENV: 'production' })).toThrow(
      /not allowed in production/,
    );
    expect(() => createLocalMailer(logger, { NODE_ENV: 'staging' })).not.toThrow();
  });
});
