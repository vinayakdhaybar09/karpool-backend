import { and, desc, eq, gt, inArray, isNull, notInArray } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { createDatabase } from '../src/db/client.ts';
import { rides, users } from '../src/db/schema.ts';
import { loadConfig, readEnvFile } from '../src/config.ts';
import { createSessionRepository } from '../src/modules/auth/repository.ts';
import { createTokens } from '../src/modules/auth/tokens.ts';

/**
 * Plays a sample co-rider against the running dev server, so one phone is enough to test requests.
 *
 *   npm run demo -- request     a sample person whose ride fits yours asks you (or offers you a seat)
 *   npm run demo -- accept      a sample person accepts your request
 *   npm run demo -- decline     a sample person declines it
 *   npm run demo -- withdraw    a sample person takes back what they sent you
 *   npm run demo -- cancel      a sample person gives up (or removes you from) a confirmed seat
 *   npm run demo -- status      shows where every request with a sample person stands
 *
 * It starts a short session for each sample person, then uses the same API as the app.
 * The sample people come from `npm run db:seed`. Never for production.
 */
const SAMPLE_PHONES = ['+14155550101', '+14155550102', '+14155550103', '+14155550104'];
const COMMANDS = ['request', 'accept', 'decline', 'withdraw', 'cancel', 'status'] as const;
type Command = (typeof COMMANDS)[number];

readEnvFile();
const config = loadConfig();
if (config.NODE_ENV === 'production') throw new Error('The demo is not for production.');

const command = process.argv[2] as Command;
if (!COMMANDS.includes(command)) {
  console.log(`Usage: npm run demo -- <${COMMANDS.join(' | ')}>`);
  process.exit(1);
}
const base = process.env.DEMO_API_URL ?? `http://127.0.0.1:${config.PORT}`;
if (!['127.0.0.1', 'localhost'].includes(new URL(base).hostname)) {
  throw new Error('The demo only talks to a server on this computer.');
}

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

async function api(method: string, path: string, token?: string, body?: object) {
  const res = await fetch(base + path, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: (await res.json()) as Json };
}

const database = createDatabase(config.DATABASE_URL);
try {
  const db = database.orm;
  // You: the most recently active person who is not a sample.
  const [me] = await db
    .select({ id: users.id })
    .from(users)
    .where(and(notInArray(users.phone, SAMPLE_PHONES), isNull(users.deletedAt)))
    .orderBy(desc(users.lastActiveAt))
    .limit(1);
  if (!me) throw new Error('Sign in on your phone first.');
  const [mine] = await db
    .select({ id: rides.id, kind: rides.kind })
    .from(rides)
    .where(
      and(
        eq(rides.userId, me.id),
        eq(rides.status, 'upcoming'),
        isNull(rides.startedAt),
        gt(rides.departAt, new Date(Date.now() - 15 * 60_000)),
      ),
    )
    .orderBy(desc(rides.createdAt))
    .limit(1);
  if (!mine) throw new Error('Post a ride on your phone first, then run this again.');

  // A session lasting as long as an access token (15 minutes), for each sample person.
  const tokens = createTokens(config.JWT_SECRET, config.ACCESS_TOKEN_MINUTES, () => new Date());
  const sessions = createSessionRepository(db);
  const samples: { token: string }[] = [];
  const people = await db
    .select({ id: users.id })
    .from(users)
    .where(inArray(users.phone, SAMPLE_PHONES));
  if (!people.length) throw new Error('There are no sample people. Run npm run db:seed first.');
  for (const { id: userId } of people) {
    const sessionId = randomUUID();
    await sessions.create({
      id: sessionId,
      userId,
      refreshHash: tokens.hash(tokens.firstRefresh(sessionId)),
      expiresAt: new Date(Date.now() + config.ACCESS_TOKEN_MINUTES * 60_000),
    });
    samples.push({ token: await tokens.signAccess({ userId, sessionId }) });
  }

  /** Every request between a sample person and you, from the sample person's side. */
  async function theirRequests() {
    const found: { token: string; name: string; rideId: string; request: Json }[] = [];
    for (const { token } of samples) {
      const { body: list } = await api('GET', '/rides?status=upcoming', token);
      for (const ride of list as Json[]) {
        const { body: requests } = await api('GET', `/rides/${ride.id}/requests`, token);
        for (const request of requests as Json[]) {
          if (request.match.id === mine!.id) {
            found.push({ token, name: request.match.name, rideId: ride.id, request });
          }
        }
      }
    }
    return found;
  }

  if (command === 'status') {
    for (const r of await theirRequests()) {
      console.log(`${r.request.direction} by the sample person, ${r.request.status}`);
    }
    console.log('Done.');
  } else if (command === 'request') {
    let sentOne = false;
    for (const { token } of samples) {
      if (sentOne) break;
      const { body: list } = await api('GET', '/rides?status=upcoming', token);
      for (const ride of list as Json[]) {
        const { body: matches } = await api('GET', `/rides/${ride.id}/matches`, token);
        if (!(matches as Json[]).some((m) => m.id === mine!.id)) continue;
        const sent = await api('POST', '/ride-requests', token, {
          rideId: ride.id,
          matchId: mine!.id,
        });
        if (sent.status === 200) {
          console.log(`A sample person sent you a ${sent.body.status} request. Check your phone.`);
          sentOne = true;
          break;
        }
      }
    }
    if (!sentOne) {
      console.log(
        'No sample ride fits yours, or one already asked. Run npm run db:seed with times near your ride, for example: npm run db:seed -- 08:30 17:45',
      );
    }
  } else {
    const wanted = {
      accept: (r: Json) => r.direction === 'received' && r.status === 'waiting',
      decline: (r: Json) => r.direction === 'received' && r.status === 'waiting',
      withdraw: (r: Json) => r.direction === 'sent' && r.status === 'waiting',
      cancel: (r: Json) => r.status === 'accepted',
    }[command];
    const target = (await theirRequests()).find((r) => wanted(r.request));
    if (!target) {
      console.log(`There is no request for a sample person to ${command} right now.`);
    } else {
      const done = await api(
        'POST',
        `/ride-requests/${target.request.id}/${command}`,
        target.token,
      );
      console.log(
        done.status === 200
          ? `A sample person did ${command}. Check your phone.`
          : `That was refused: ${done.body.message}`,
      );
    }
  }
} finally {
  await database.close();
}
