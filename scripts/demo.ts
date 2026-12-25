import { and, desc, eq, gt, inArray, isNotNull, isNull, notInArray, sql } from 'drizzle-orm';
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
 *   npm run demo -- leave-now   moves your ride, and the one it is confirmed with, to leave right now
 *   npm run demo -- start       the sample driver of your confirmed ride starts it
 *   npm run demo -- end         the sample driver ends it
 *   npm run demo -- rate [1-5]  sample people rate you on rides you finished (or "none": we did not ride)
 *   npm run demo -- write [text]  a sample person you have a request with writes to you in chat
 *   npm run demo -- history     adds three finished, rated sample rides to your history, so that your
 *                               own rating shows (it appears from the third)
 *
 * It starts a short session for each sample person, then uses the same API as the app.
 * The sample people come from `npm run db:seed`. Never for production.
 */
const SAMPLE_PHONES = ['+14155550101', '+14155550102', '+14155550103', '+14155550104'];
const COMMANDS = [
  'request',
  'accept',
  'decline',
  'withdraw',
  'cancel',
  'status',
  'leave-now',
  'start',
  'end',
  'rate',
  'history',
  'write',
] as const;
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
  // The ride each command is about: a coming one, one under way (to end), or one just finished (to rate).
  const stage =
    { end: 'started', rate: 'completed', history: 'any' }[command as string] ?? 'coming';
  const [mine] = await db
    .select({ id: rides.id, kind: rides.kind })
    .from(rides)
    .where(
      and(
        eq(rides.userId, me.id),
        stage === 'completed'
          ? eq(rides.status, 'completed')
          : stage === 'any'
            ? inArray(rides.status, ['upcoming', 'completed'])
            : eq(rides.status, 'upcoming'),
        stage === 'started'
          ? isNotNull(rides.startedAt)
          : stage === 'coming'
            ? isNull(rides.startedAt)
            : undefined,
        stage === 'coming' ? gt(rides.departAt, new Date(Date.now() - 15 * 60_000)) : undefined,
      ),
    )
    .orderBy(desc(rides.createdAt))
    .limit(1);
  if (!mine) {
    throw new Error(
      {
        started: 'You have no ride under way. Start it first.',
        completed: 'You have no finished ride yet.',
        any: 'Post a ride on your phone first, then run this again.',
        coming: 'Post a ride on your phone first, then run this again.',
      }[stage]!,
    );
  }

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
  async function theirRequests(status: 'upcoming' | 'completed' = 'upcoming') {
    const found: { token: string; name: string; rideId: string; kind: string; request: Json }[] =
      [];
    for (const { token } of samples) {
      const { body: list } = await api('GET', `/rides?status=${status}`, token);
      for (const ride of list as Json[]) {
        const { body: requests } = await api('GET', `/rides/${ride.id}/requests`, token);
        for (const request of requests as Json[]) {
          if (request.match.id === mine!.id) {
            found.push({
              token,
              name: request.match.name,
              rideId: ride.id,
              kind: ride.kind,
              request,
            });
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
  } else if (command === 'leave-now') {
    await db.execute(sql`
      update rides set depart_at = now() where id = ${mine.id}::uuid or id in (
        select case when offer_ride_id = ${mine.id}::uuid then seek_ride_id else offer_ride_id end
        from ride_requests
        where status = 'accepted' and (offer_ride_id = ${mine.id}::uuid or seek_ride_id = ${mine.id}::uuid))`);
    console.log('Your ride, and the one it is confirmed with, now leave right now. Open My rides.');
  } else if (command === 'start' || command === 'end') {
    const target = (await theirRequests()).find(
      (r) => r.kind === 'offer' && r.request.status === 'accepted',
    );
    if (!target) {
      console.log(
        mine.kind === 'offer'
          ? `You are the driver: ${command} the ride in the app.`
          : 'No sample driver is confirmed on your ride. Ask for a seat and accept first.',
      );
    } else {
      const done = await api('POST', `/rides/${target.rideId}/${command}`, target.token);
      console.log(
        done.status === 200
          ? `The sample driver did ${command} the ride. Check your phone.`
          : `That was refused: ${done.body.message}`,
      );
    }
  } else if (command === 'rate') {
    const arg = process.argv[3];
    const stars = arg === 'none' ? null : Number(arg ?? 5);
    let rated = 0;
    for (const t of await theirRequests('completed')) {
      const { body: people } = await api('GET', `/rides/${t.rideId}/people`, t.token);
      for (const person of people as Json[]) {
        if (person.match.id !== mine.id || !person.canRate) continue;
        const done = await api('POST', `/ride-requests/${person.requestId}/rating`, t.token, {
          stars,
        });
        if (done.status === 200) rated += 1;
        else console.log(`That was refused: ${done.body.message}`);
      }
    }
    console.log(
      rated
        ? `${rated} sample ${rated === 1 ? 'person' : 'people'} rated you. Check your profile.`
        : 'No sample person has a finished ride with you that they can still rate.',
    );
  } else if (command === 'write') {
    const text =
      process.argv.slice(3).join(' ').trim() || 'Hi! I will be there a few minutes early.';
    const target = (await theirRequests()).find((r) =>
      ['waiting', 'accepted'].includes(r.request.status),
    );
    if (!target) {
      console.log('No sample person has an open request with you. Run request first.');
    } else {
      // Opens the chat if there is none, then writes in it.
      const chat = await api('POST', '/conversations', target.token, {
        rideId: target.rideId,
        matchId: mine.id,
      });
      const sent =
        chat.status === 200
          ? await api('POST', `/conversations/${chat.body.id}/messages`, target.token, { text })
          : chat;
      console.log(
        sent.status === 200
          ? 'A sample person wrote to you. Check your chats.'
          : `That was refused: ${sent.body.message}`,
      );
    }
  } else if (command === 'history') {
    // Three finished rides, one with each of three sample people, each rating you.
    const sampleIds = people.map((p) => p.id).slice(0, 3);
    const given = [5, 4, 5];
    for (const [i, sampleId] of sampleIds.entries()) {
      const daysAgo = 2 + i;
      const copy = async (userId: string, kind: 'offer' | 'request') => {
        const result = await db.execute(sql`
          insert into rides (user_id, kind, pool_type, status, from_place, to_place, from_point, to_point,
            via_points, line, open_line, distance_m, duration_s, via, roads, depart_at, started_at, ended_at,
            seats, seats_left, price_cents)
          select ${userId}::uuid, ${kind}, 'car', 'completed', from_place, to_place, from_point, to_point,
            via_points, line, open_line, distance_m, duration_s, via, roads,
            now() - make_interval(days => ${daysAgo}), now() - make_interval(days => ${daysAgo}),
            now() - make_interval(days => ${daysAgo}) + interval '30 minutes',
            ${kind === 'offer' ? 3 : 1}, ${kind === 'offer' ? 2 : 0}, ${kind === 'offer' ? 400 : null}
          from rides where id = ${mine.id}::uuid
          returning id`);
        return (result.rows[0] as { id: string }).id;
      };
      const offerId = await copy(sampleId, 'offer');
      const seekId = await copy(me.id, 'request');
      const stop = sql`jsonb_build_object('name', 'Meeting point', 'latitude', 0, 'longitude', 0, 'alongM', 0, 'at', now()::text)`;
      const request = await db.execute(sql`
        insert into ride_requests (offer_ride_id, seek_ride_id, sent_by, status, seats, price_cents, pickup, "drop")
        values (${offerId}::uuid, ${seekId}::uuid, 'rider', 'accepted', 1, 400, ${stop}, ${stop})
        returning id`);
      await db.execute(sql`
        insert into ratings (request_id, rater_id, ratee_id, stars)
        values (${(request.rows[0] as { id: string }).id}::uuid, ${sampleId}::uuid, ${me.id}::uuid, ${given[i]!})`);
    }
    console.log(
      'Added three finished sample rides with ratings of 5, 4 and 5. Open How riders see you.',
    );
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
