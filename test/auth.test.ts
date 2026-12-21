import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.ts';
import { rateLimits, sessions, users, verificationCodes } from '../src/db/schema.ts';
import { createLogger } from '../src/http/logging.ts';
import { createLocalSmsVerifier } from '../src/providers/sms/local.ts';
import { emptyTables, serve, testConfig, testDatabase } from './helpers.ts';

const { orm: db } = testDatabase();
const phone = '+14155550123';
const CODE = '4321';

let time: number;
const now = () => new Date(time);
const passes = (seconds: number) => {
  time += seconds * 1000;
};

let api: Awaited<ReturnType<typeof serve>>;
beforeAll(async () => {
  api = await serve({ now, config: { ...testConfig, DEV_OTP_CODE: CODE } });
});
beforeEach(async () => {
  // Mid-window, so a test never crosses a rate limit window by accident.
  time = Date.parse('2026-12-22T12:10:00Z');
  await emptyTables(db);
});
afterAll(async () => {
  await api.close();
  await testDatabase().close();
});

async function call(path: string, body?: object, token?: string) {
  const res = await api.request(path, {
    method: body || path === '/auth/sign-out' ? 'POST' : 'GET',
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: (await res.json()) as Record<string, string> };
}

const send = (to = phone) => call('/auth/otp/send', { phone: to });
const verify = (code = CODE, to = phone) => call('/auth/otp/verify', { phone: to, code });
const refresh = (refreshToken: string) => call('/auth/refresh', { refreshToken });
const me = (token: string) => call('/users/me', undefined, token);

async function signIn() {
  await send();
  const { body } = await verify();
  return body as { token: string; refreshToken: string };
}

describe('sign-in', () => {
  it('creates the user once and records the accepted terms', async () => {
    const { token } = await signIn();
    expect((await me(token)).body).toMatchObject({
      phone,
      firstName: '',
      workEmailVerified: false,
    });

    passes(31);
    await signIn();
    const rows = await db.select().from(users);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ termsVersion: '2026-12', termsAcceptedAt: expect.any(Date) });
  });

  it('refuses a bad phone number or code with 400', async () => {
    expect((await send('+441234567890')).status).toBe(400);
    expect((await call('/auth/otp/send', {})).body.message).toBe('Enter a valid US mobile number');
    expect((await verify('12')).status).toBe(400);
  });

  it('answers a wrong code with 400 and stops after five', async () => {
    await send();
    for (let i = 0; i < 5; i += 1) expect((await verify('0000')).status).toBe(400);
    expect((await verify()).status).toBe(400);
  });

  it('counts guesses made at the same moment', async () => {
    await send();
    await Promise.all(Array.from({ length: 8 }, () => verify('0000')));
    const [row] = await db.select().from(verificationCodes);
    expect(row?.attempts).toBe(5);
  });

  it('refuses an expired code and a used one', async () => {
    await send();
    passes(601);
    expect((await verify()).status).toBe(400);
    await send();
    expect((await verify()).status).toBe(200);
    expect((await verify()).status).toBe(400);
  });

  it('stores only a hash of the code', async () => {
    await send();
    const [row] = await db.select().from(verificationCodes);
    expect(row?.codeHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('sends once per 30 seconds and five times an hour', async () => {
    await send();
    await verify('0000');
    expect((await send()).status).toBe(200);
    const [row] = await db.select().from(verificationCodes);
    expect(row?.attempts, 'no new code was made').toBe(1);

    for (let i = 0; i < 4; i += 1) {
      passes(31);
      expect((await send()).status).toBe(200);
    }
    passes(31);
    expect((await send()).status).toBe(429);
  });

  it('limits one address across many numbers', async () => {
    const statuses = [];
    for (let i = 0; i < 21; i += 1) statuses.push((await send(`+141555501${10 + i}`)).status);
    expect(statuses.slice(0, 20).every((s) => s === 200)).toBe(true);
    expect(statuses[20]).toBe(429);
    expect(await db.select().from(rateLimits)).not.toHaveLength(0);
  });

  it('limits checks for one number', async () => {
    const statuses = [];
    for (let i = 0; i < 16; i += 1) statuses.push((await verify('0000')).status);
    expect(statuses[15]).toBe(429);
  });
});

describe('sessions', () => {
  it('needs a valid token', async () => {
    expect((await call('/users/me')).status).toBe(401);
    expect((await me('nonsense')).status).toBe(401);
  });

  it('expires the access token after 15 minutes', async () => {
    const { token } = await signIn();
    passes(14 * 60);
    expect((await me(token)).status).toBe(200);
    passes(2 * 60);
    expect((await me(token)).status).toBe(401);
  });

  it('gives a new pair on refresh', async () => {
    const first = await signIn();
    passes(16 * 60);
    const second = await refresh(first.refreshToken);
    expect(second.status).toBe(200);
    expect(second.body.refreshToken).not.toBe(first.refreshToken);
    expect((await me(second.body.token!)).status).toBe(200);
  });

  it('ends the session when an old refresh token is used again', async () => {
    const first = await signIn();
    const second = await refresh(first.refreshToken);
    passes(31);
    expect((await refresh(first.refreshToken)).status).toBe(401);
    expect((await refresh(second.body.refreshToken!)).status).toBe(401);
    expect((await me(second.body.token!)).status).toBe(401);
  });

  it('gives the same answer when the reply was lost', async () => {
    const first = await signIn();
    const lost = await refresh(first.refreshToken);
    passes(20);
    const again = await refresh(first.refreshToken);
    expect(again.body.refreshToken).toBe(lost.body.refreshToken);
    expect((await refresh(again.body.refreshToken!)).status).toBe(200);
  });

  it('survives two refreshes at the same moment', async () => {
    const first = await signIn();
    const [a, b] = await Promise.all([refresh(first.refreshToken), refresh(first.refreshToken)]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(a.body.refreshToken).toBe(b.body.refreshToken);
    expect((await refresh(a.body.refreshToken!)).status).toBe(200);
  });

  it('lasts 60 days from the last refresh', async () => {
    const first = await signIn();
    passes(61 * 24 * 3600);
    expect((await refresh(first.refreshToken)).status).toBe(401);
  });

  it('refuses a made-up refresh token', async () => {
    expect((await refresh('not-a-token')).status).toBe(401);
    expect((await refresh('00000000-0000-4000-8000-000000000000.abc')).status).toBe(401);
  });

  it('stops working at once after sign-out, leaving other devices signed in', async () => {
    const phoneOne = await signIn();
    passes(31);
    const phoneTwo = await signIn();
    expect((await call('/auth/sign-out', undefined, phoneOne.token)).status).toBe(200);
    expect((await me(phoneOne.token)).status).toBe(401);
    expect((await refresh(phoneOne.refreshToken)).status).toBe(401);
    expect((await me(phoneTwo.token)).status).toBe(200);
  });

  it('refuses a deleted user', async () => {
    const { token, refreshToken } = await signIn();
    await db.update(users).set({ deletedAt: now() }).where(eq(users.phone, phone));
    expect((await me(token)).status).toBe(401);
    expect((await refresh(refreshToken)).status).toBe(401);
  });

  it('stores only hashes of refresh tokens', async () => {
    const { refreshToken } = await signIn();
    const [row] = await db.select().from(sessions);
    expect(row?.refreshHash).not.toContain(refreshToken.split('.')[1]);
  });
});

describe('local SMS provider', () => {
  const options = { db, now, logger: createLogger('silent') };

  it('is refused in production', () => {
    expect(() =>
      createLocalSmsVerifier({ ...options, config: { ...testConfig, NODE_ENV: 'production' } }),
    ).toThrow(/production/);
    expect(() =>
      loadConfig({
        NODE_ENV: 'production',
        DATABASE_URL: 'postgres://u:p@example.test/db',
        JWT_SECRET: testConfig.JWT_SECRET,
        DEV_OTP_CODE: '1234',
      }),
    ).toThrow(/DEV_OTP_CODE: is not allowed/);
  });

  it('prints the code only in development', async () => {
    for (const [environment, printed] of [
      ['development', true],
      ['staging', false],
    ] as const) {
      const lines: string[] = [];
      const sms = createLocalSmsVerifier({
        ...options,
        logger: createLogger('info', { write: (line: string) => void lines.push(line) }),
        config: { ...testConfig, NODE_ENV: environment, DEV_OTP_CODE: '7777' },
      });
      await sms.send(phone);
      expect(lines.join('').includes('7777')).toBe(printed);
      expect(lines.join('')).not.toContain(phone);
    }
  });
});
