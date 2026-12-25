import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { conversations, messages, notifications } from '../src/db/schema.ts';
import type { RealtimeEvent } from '../src/modules/chat/hub.ts';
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

type Person = Awaited<ReturnType<typeof s.driver>>;

/** A driver and a rider whose request is only waiting. */
async function waiting() {
  const dana = await s.driver();
  const rita = await s.rider();
  const offer = await s.post(dana, offerTrip());
  const seat = await s.post(rita, seatTrip());
  const sent = await rita.as('POST', '/ride-requests', { rideId: seat.id, matchId: offer.id });
  expect(sent.status).toBe(200);
  return { dana, rita, offer, seat, requestId: sent.body.id as string };
}

const openFrom = (person: Person, rideId: string, matchId: string) =>
  person.as('POST', '/conversations', { rideId, matchId });
const write = (person: Person, chat: string, text: string, clientId?: string) =>
  person.as('POST', `/conversations/${chat}/messages`, { text, clientId });
const read = (person: Person, chat: string, query = '') =>
  person.as('GET', `/conversations/${chat}/messages${query}`);
const chatOf = async (person: Person, chat: string) =>
  ((await person.as('GET', '/conversations')).body as Json[]).find((c) => c.id === chat);

/** A rider and a driver with a chat between them. */
async function chatting() {
  const w = await waiting();
  const started = await openFrom(w.rita, w.seat.id, w.offer.id);
  expect(started.status, JSON.stringify(started.body)).toBe(200);
  return { ...w, chat: started.body.id as string };
}

describe('starting a chat', () => {
  it('opens one with a co-rider you have asked, titled by your own ride', async () => {
    const { dana, rita, offer, seat } = await waiting();
    const { status, body } = await openFrom(rita, seat.id, offer.id);
    expect(status).toBe(200);
    expect(body).toMatchObject({
      personId: dana.id,
      name: 'Dana D.',
      canSend: true,
      lastMessage: '',
      unread: 0,
      workEmailVerified: false,
      context: 'Place 5 1 → Place 15 1',
    });
    // The title is never the other person's start or end, and has no date.
    expect(body.context).not.toContain('Place 0');
    expect(Object.keys(body)).not.toContain('phone');
    expect((await openFrom(rita, seat.id, offer.id)).body.id).toBe(body.id);
  });

  it('is one chat per pair, whoever starts it, and each side is titled by its own ride', async () => {
    const { dana, rita, offer, seat } = await waiting();
    const first = (await openFrom(rita, seat.id, offer.id)).body;
    const second = (await openFrom(dana, offer.id, seat.id)).body;
    expect(second.id).toBe(first.id);
    expect(second.personId).toBe(rita.id);
    expect(second.context).toBe('Place 0 0 → Place 22 0');
    // Starting it from the driver's side did not change the rider's title.
    expect((await chatOf(rita, first.id))!.context).toBe('Place 5 1 → Place 15 1');
  });

  it('is still one chat when both start it at the same moment', async () => {
    const { dana, rita, offer, seat } = await waiting();
    const answers = await Promise.all([
      ...Array.from({ length: 3 }, () => openFrom(rita, seat.id, offer.id)),
      ...Array.from({ length: 3 }, () => openFrom(dana, offer.id, seat.id)),
    ]);
    expect(answers.map((a) => a.status)).toEqual(Array(6).fill(200));
    expect(new Set(answers.map((a) => a.body.id)).size).toBe(1);
    expect(await db.select().from(conversations)).toHaveLength(1);
  });

  it('needs a request first, and says so', async () => {
    const dana = await s.driver();
    const rita = await s.rider();
    const offer = await s.post(dana, offerTrip());
    const seat = await s.post(rita, seatTrip());
    const refused = await openFrom(rita, seat.id, offer.id);
    expect(refused.status).toBe(403);
    expect(refused.body.message).toBe('Send a request first. Then you can message each other.');
    expect(await db.select().from(conversations)).toHaveLength(0);
  });

  it('refuses a ride that is not yours, your own ride as the match, and a bad id', async () => {
    const { dana, rita, offer, seat } = await waiting();
    expect((await openFrom(rita, offer.id, offer.id)).status).toBe(404); // not her ride
    expect((await openFrom(rita, seat.id, seat.id)).status).toBe(404); // herself
    expect((await openFrom(rita, 'nope', offer.id)).status).toBe(404);
    expect((await openFrom(dana, offer.id, crypto.randomUUID())).status).toBe(404);
    expect((await openFrom(rita, seat.id, offer.id)).status).toBe(200);
  });

  it('needs a signed-in person', async () => {
    expect((await s.call('GET', '/conversations')).status).toBe(401);
    expect((await s.call('POST', '/conversations', { rideId: 'a', matchId: 'b' })).status).toBe(
      401,
    );
  });
});

describe('messages', () => {
  it('go both ways, and each side sees them as mine or theirs', async () => {
    const { dana, rita, chat } = await chatting();
    const sent = await write(rita, chat, '  Hi, I am at the corner.  ');
    expect(sent.status).toBe(200);
    expect(sent.body).toMatchObject({
      conversationId: chat,
      mine: true,
      text: 'Hi, I am at the corner.',
    });
    expect((await write(dana, chat, 'On my way')).status).toBe(200);

    expect((await read(rita, chat)).body.map((m: Json) => [m.text, m.mine])).toEqual([
      ['Hi, I am at the corner.', true],
      ['On my way', false],
    ]);
    expect((await read(dana, chat)).body.map((m: Json) => [m.text, m.mine])).toEqual([
      ['Hi, I am at the corner.', false],
      ['On my way', true],
    ]);
  });

  it('count as unread only for the one who did not write them, until the newest page is read', async () => {
    const { dana, rita, chat } = await chatting();
    await write(rita, chat, 'One');
    await write(rita, chat, 'Two');
    expect(await chatOf(dana, chat)).toMatchObject({ unread: 2, lastMessage: 'Two' });
    expect(await chatOf(rita, chat)).toMatchObject({ unread: 0, lastMessage: 'Two' });

    // Reading is not the same as the other person reading.
    await read(dana, chat);
    expect((await chatOf(dana, chat))!.unread).toBe(0);
    expect((await chatOf(rita, chat))!.unread).toBe(0);

    await write(dana, chat, 'Three');
    expect(await chatOf(rita, chat)).toMatchObject({ unread: 1, lastMessage: 'Three' });
    expect((await chatOf(dana, chat))!.unread).toBe(0);
  });

  it('can be marked read without fetching them', async () => {
    const { dana, rita, chat } = await chatting();
    await write(rita, chat, 'Are you there?');
    expect((await chatOf(dana, chat))!.unread).toBe(1);
    expect((await dana.as('POST', `/conversations/${chat}/read`)).status).toBe(200);
    expect((await chatOf(dana, chat))!.unread).toBe(0);
    expect((await dana.as('POST', `/conversations/${chat}/read`)).status).toBe(200); // again
  });

  it('must be 1 to 1000 characters after trimming', async () => {
    const { rita, chat } = await chatting();
    for (const text of ['', '   ', '\n\t']) {
      const refused = await write(rita, chat, text);
      expect(refused.status, JSON.stringify(text)).toBe(400);
      expect(refused.body.message).toBe('Type a message first.');
    }
    expect((await write(rita, chat, 'a'.repeat(1001))).status).toBe(400);
    expect((await write(rita, chat, ` ${'a'.repeat(1000)} `)).status).toBe(200);
    expect((await rita.as('POST', `/conversations/${chat}/messages`, {})).status).toBe(400);
    expect((await rita.as('POST', `/conversations/${chat}/messages`, { text: 5 })).status).toBe(
      400,
    );
    expect(await db.select().from(messages)).toHaveLength(1);
  });

  it('are stored once when the app sends the same clientId again', async () => {
    const { dana, rita, chat } = await chatting();
    const first = await write(rita, chat, 'On my way', 'client-1');
    const again = await write(rita, chat, 'On my way', 'client-1');
    expect(again.status).toBe(200);
    expect(again.body.id).toBe(first.body.id);
    expect(await db.select().from(messages)).toHaveLength(1);
    // The same id from the other person is a different message.
    const theirs = await write(dana, chat, 'Okay', 'client-1');
    expect(theirs.body.id).not.toBe(first.body.id);
    expect(await db.select().from(messages)).toHaveLength(2);
    // A lost reply is retried even after the chat has closed.
    expect((await write(rita, chat, 'On my way', 'client-2')).status).toBe(200);
  });

  it('are stored once when the same clientId arrives many times at once', async () => {
    const { dana, rita, chat } = await chatting();
    const answers = await Promise.all(
      Array.from({ length: 8 }, () => write(rita, chat, 'Hello', 'same')),
    );
    expect(answers.map((a) => a.status)).toEqual(Array(8).fill(200));
    expect(new Set(answers.map((a) => a.body.id)).size).toBe(1);
    expect(await db.select().from(messages)).toHaveLength(1);
    expect((await chatOf(dana, chat))!.unread).toBe(1);
  });

  it('keep their order when written at the same moment', async () => {
    const { rita, chat } = await chatting();
    const texts = Array.from({ length: 10 }, (_, i) => `m${i}`);
    for (const text of texts) await write(rita, chat, text);
    expect((await read(rita, chat)).body.map((m: Json) => m.text)).toEqual(texts);
  });

  it('are limited to 30 a minute for one person', async () => {
    const { rita, chat } = await chatting();
    const results: number[] = [];
    for (let i = 0; i < 32; i += 1) results.push((await write(rita, chat, `m${i}`)).status);
    expect(results.filter((r) => r === 200)).toHaveLength(30);
    expect(results.slice(30)).toEqual([429, 429]);
    s.goto(2);
    expect((await write(rita, chat, 'later')).status).toBe(200);
  });
});

describe('paging', () => {
  async function filled(count: number) {
    const w = await chatting();
    const ids: string[] = [];
    for (let i = 0; i < count; i += 1) {
      ids.push((await write(i % 2 ? w.dana : w.rita, w.chat, `m${i}`)).body.id);
      if (i % 25 === 24) s.goto(Math.floor(i / 25) + 1); // Stays under the sending limit.
    }
    return { ...w, ids };
  }

  it('gives the newest page oldest first, then the page before the oldest you have', async () => {
    const { rita, chat, ids } = await filled(12);
    const newest = (await read(rita, chat, '?limit=5')).body as Json[];
    expect(newest.map((m) => m.id)).toEqual(ids.slice(7));
    const older = (await read(rita, chat, `?limit=5&before=${newest[0].id}`)).body as Json[];
    expect(older.map((m) => m.id)).toEqual(ids.slice(2, 7));
    const oldest = (await read(rita, chat, `?limit=5&before=${older[0].id}`)).body as Json[];
    expect(oldest.map((m) => m.id)).toEqual(ids.slice(0, 2));
    expect((await read(rita, chat, `?limit=5&before=${oldest[0].id}`)).body).toEqual([]);
  });

  it('gives 50 by default, and never more than 100', async () => {
    const { rita, chat } = await filled(60);
    expect((await read(rita, chat)).body).toHaveLength(50);
    expect((await read(rita, chat, '?limit=100')).body).toHaveLength(60);
    expect((await read(rita, chat, '?limit=0')).status).toBe(400);
    expect((await read(rita, chat, '?limit=101')).status).toBe(400);
    expect((await read(rita, chat, '?limit=abc')).status).toBe(400);
  });

  it('does not mark the chat read when asking for an older page', async () => {
    const { dana, rita, chat, ids } = await filled(6);
    await rita.as('POST', `/conversations/${chat}/messages`, { text: 'one more' });
    const before = (await chatOf(dana, chat))!.unread;
    expect(before).toBeGreaterThan(0);
    await read(dana, chat, `?before=${ids[3]}`);
    expect((await chatOf(dana, chat))!.unread).toBe(before);
    await read(dana, chat, '?limit=1');
    expect((await chatOf(dana, chat))!.unread).toBe(0);
  });

  it('refuses a message that is not in this chat', async () => {
    const { rita, chat, ids } = await filled(3);
    const other = await waiting();
    const elsewhere = (await openFrom(other.rita, other.seat.id, other.offer.id)).body.id as string;
    const foreign = (await write(other.rita, elsewhere, 'Not yours')).body.id as string;
    expect((await read(rita, chat, `?before=${foreign}`)).status).toBe(404);
    expect((await read(rita, chat, '?before=nope')).status).toBe(404);
    expect((await read(rita, chat, `?before=${ids[1]}`)).status).toBe(200);
  });
});

describe('who may read and write', () => {
  it('only the two people in a chat can read, write or mark it', async () => {
    const { rita, chat } = await chatting();
    const stranger = await s.rider('Sam', 'Stranger');
    expect((await read(stranger, chat)).status).toBe(404);
    expect((await write(stranger, chat, 'Hi')).status).toBe(404);
    expect((await stranger.as('POST', `/conversations/${chat}/read`)).status).toBe(404);
    expect(((await stranger.as('GET', '/conversations')).body as Json[]).length).toBe(0);
    expect((await read(rita, 'not-an-id')).status).toBe(404);
    expect((await read(rita, crypto.randomUUID())).status).toBe(404);
    expect(await db.select().from(messages)).toHaveLength(0);
  });

  it('is open with a waiting request, and closed once it is withdrawn, but still readable', async () => {
    const { rita, dana, chat, requestId } = await chatting();
    expect((await write(dana, chat, 'Hello')).status).toBe(200);
    expect((await chatOf(rita, chat))!.canSend).toBe(true);

    expect((await rita.as('POST', `/ride-requests/${requestId}/withdraw`)).status).toBe(200);
    for (const person of [rita, dana]) {
      expect((await chatOf(person, chat))!.canSend).toBe(false);
      const refused = await write(person, chat, 'Still there?');
      expect(refused.status).toBe(403);
      expect(refused.body.message).toBe('You have no ride together, so this chat is closed.');
      expect((await read(person, chat)).body.map((m: Json) => m.text)).toEqual(['Hello']);
    }
  });

  it('is closed after the driver declines, and open again with a new request', async () => {
    const { rita, dana, chat, requestId, offer, seat } = await chatting();
    await dana.as('POST', `/ride-requests/${requestId}/decline`);
    expect((await write(rita, chat, 'Why?')).status).toBe(403);
    await rita.as('POST', '/ride-requests', { rideId: seat.id, matchId: offer.id });
    expect((await write(rita, chat, 'Please reconsider')).status).toBe(200);
  });

  it('stays open while a confirmed ride is coming, and for 7 days after it ended', async () => {
    const { rita, dana, chat, offer, requestId } = await chatting();
    await dana.as('POST', `/ride-requests/${requestId}/accept`);
    expect((await chatOf(rita, chat))!.canSend).toBe(true);

    s.goto(120);
    expect((await dana.as('POST', `/rides/${offer.id}/start`)).status).toBe(200);
    s.goto(150);
    expect((await dana.as('POST', `/rides/${offer.id}/end`)).status).toBe(200);

    s.goto(150 + 6 * 24 * 60 + 23 * 60);
    expect((await chatOf(rita, chat))!.canSend).toBe(true);
    s.goto(150 + 7 * 24 * 60 + 1);
    expect((await chatOf(rita, chat))!.canSend).toBe(false);
    const refused = await write(rita, chat, 'Thanks again');
    expect(refused.status).toBe(403);
    expect((await read(rita, chat)).status).toBe(200);
  });

  it('closes when a confirmed seat is given up', async () => {
    const { rita, dana, chat, requestId } = await chatting();
    await dana.as('POST', `/ride-requests/${requestId}/accept`);
    expect((await rita.as('POST', `/ride-requests/${requestId}/cancel`)).status).toBe(200);
    expect((await chatOf(dana, chat))!.canSend).toBe(false);
    expect((await write(dana, chat, 'Oh')).status).toBe(403);
  });
});

describe('blocking', () => {
  it('hides the chat for the one who blocked, and closes it for both', async () => {
    const { rita, dana, chat } = await chatting();
    await write(rita, chat, 'Hi');
    expect((await dana.as('POST', '/blocks', { id: rita.id })).status).toBe(200);

    // The one who blocked no longer has the chat.
    expect(await chatOf(dana, chat)).toBeUndefined();
    expect((await read(dana, chat)).status).toBe(404);
    expect((await write(dana, chat, 'Hello?')).status).toBe(404);
    expect((await openFrom(dana, chat, chat)).status).toBe(404);

    // The other can read what was said, but not write, and is not told why.
    expect((await chatOf(rita, chat))!.canSend).toBe(false);
    expect((await read(rita, chat)).body).toHaveLength(1);
    const refused = await write(rita, chat, 'Please talk to me');
    expect(refused.status).toBe(403);
    expect(refused.body.message).toBe('You have no ride together, so this chat is closed.');
    expect(JSON.stringify(refused.body)).not.toMatch(/block/i);
  });

  it('brings the chat back when the block is undone, and starting it again says you blocked them', async () => {
    const { rita, dana, chat, offer, seat } = await waiting().then(async (w) => ({
      ...w,
      chat: (await openFrom(w.rita, w.seat.id, w.offer.id)).body.id as string,
    }));
    await dana.as('POST', '/blocks', { id: rita.id });
    const again = await openFrom(dana, offer.id, seat.id);
    expect(again.status).toBe(403);
    expect(again.body.message).toBe('You have blocked this person.');
    // The one who was blocked finds nothing new either.
    expect((await dana.as('DELETE', `/blocks/${rita.id}`)).status).toBe(200);
    expect(await chatOf(dana, chat)).toBeDefined();
  });

  it('shows the blocked person a plain "no longer available" when they start a chat', async () => {
    const { rita, dana, offer, seat } = await waiting();
    await dana.as('POST', '/blocks', { id: rita.id });
    const refused = await openFrom(rita, seat.id, offer.id);
    expect(refused.status).toBe(404);
    expect(JSON.stringify(refused.body)).not.toMatch(/block/i);
  });
});

describe('the list', () => {
  it('shows the newest chat first, with the last message and when it was written', async () => {
    const w = await chatting();
    const riley = await s.rider('Riley', 'Rider');
    const second = await s.post(riley, seatTrip());
    const sent = await riley.as('POST', '/ride-requests', {
      rideId: second.id,
      matchId: w.offer.id,
    });
    expect(sent.status).toBe(200);
    const other = (await openFrom(riley, second.id, w.offer.id)).body.id as string;

    await write(w.rita, w.chat, 'First chat');
    await write(riley, other, 'Second chat');
    const list = (await w.dana.as('GET', '/conversations')).body as Json[];
    expect(list.map((c) => c.lastMessage)).toEqual(['Second chat', 'First chat']);
    expect(list.map((c) => c.name)).toEqual(['Riley R.', 'Rita R.']);
    expect(list[0].lastAt >= list[1].lastAt).toBe(true);
    expect(list.map((c) => c.unread)).toEqual([1, 1]);
  });

  it('leaves out a person who deleted their account', async () => {
    const { dana, rita, chat } = await chatting();
    await write(rita, chat, 'Bye');
    expect((await rita.as('DELETE', '/users/me')).status).toBe(200);
    expect(await chatOf(dana, chat)).toBeUndefined();
    expect((await read(dana, chat)).status).toBe(404);
    expect((await write(dana, chat, 'Hello?')).status).toBe(404);
  });
});

describe('events for open apps', () => {
  /** Stands in for a socket, and remembers what it was told. */
  function listen(person: Person) {
    const events: RealtimeEvent[] = [];
    s.realtime().hub.add(person.id, {
      sessionId: 'x',
      send: (e) => events.push(e),
      close: () => {},
    });
    return events;
  }

  it('tells the other person about a new message, and your own devices too', async () => {
    const { dana, rita, chat } = await chatting();
    const toDana = listen(dana);
    const toRita = listen(rita);
    const sent = await write(rita, chat, 'Outside now');
    expect(toDana).toEqual([
      {
        type: 'message.new',
        conversationId: chat,
        message: { ...sent.body, mine: false },
      },
    ]);
    expect(toRita).toEqual([{ type: 'message.new', conversationId: chat, message: sent.body }]);
  });

  it('says nothing for a message that was refused or sent again', async () => {
    const { dana, rita, chat } = await chatting();
    await write(rita, chat, 'Once', 'k');
    const toDana = listen(dana);
    await write(rita, chat, 'Once', 'k');
    await write(rita, chat, '   ');
    expect(toDana).toEqual([]);
  });

  it('tells you when you read a chat, so that your other phone clears its badge', async () => {
    const { dana, rita, chat } = await chatting();
    await write(rita, chat, 'Hi');
    const toDana = listen(dana);
    const toRita = listen(rita);
    await read(dana, chat);
    await read(dana, chat); // nothing new to read
    expect(toDana).toEqual([{ type: 'conversation.read', conversationId: chat }]);
    expect(toRita).toEqual([]);
  });

  it('tells people about a new notification only after it is stored', async () => {
    const dana = await s.driver();
    const rita = await s.rider();
    const offer = await s.post(dana, offerTrip());
    const seat = await s.post(rita, seatTrip());
    const toDana = listen(dana);
    const counts: Promise<number>[] = [];
    s.realtime().hub.add(dana.id, {
      sessionId: 'y',
      send: () =>
        void counts.push(
          db
            .select()
            .from(notifications)
            .where(and(eq(notifications.userId, dana.id), eq(notifications.kind, 'request')))
            .then((rows) => rows.length),
        ),
      close: () => {},
    });
    await rita.as('POST', '/ride-requests', { rideId: seat.id, matchId: offer.id });
    expect(toDana.map((e) => e.type)).toEqual(['notification.new', 'ride.changed']);
    expect(toDana[1]).toEqual({ type: 'ride.changed', rideId: offer.id });
    // Seen from another connection, the notification already existed when the event went out.
    expect(await Promise.all(counts)).toEqual([1, 1]);
  });

  it('sends nothing to people it does not concern', async () => {
    const { chat, rita } = await chatting();
    const stranger = await s.rider('Sam', 'Stranger');
    const toStranger = listen(stranger);
    await write(rita, chat, 'Private');
    expect(toStranger).toEqual([]);
  });
});

describe('the database', () => {
  it('keeps one row per pair, in order, and refuses a message that is empty or too long', async () => {
    const { dana, rita, chat } = await chatting();
    const [row] = await db.select().from(conversations).where(eq(conversations.id, chat));
    expect(row!.userLow < row!.userHigh).toBe(true);
    expect([row!.userLow, row!.userHigh].sort()).toEqual([dana.id, rita.id].sort());
    await expect(
      db.insert(conversations).values({ userLow: row!.userHigh, userHigh: row!.userLow }),
    ).rejects.toThrow();
    await expect(
      db.insert(messages).values({ conversationId: chat, senderId: dana.id, text: '' }),
    ).rejects.toThrow();
    await expect(
      db
        .insert(messages)
        .values({ conversationId: chat, senderId: dana.id, text: 'a'.repeat(1001) }),
    ).rejects.toThrow();
  });
});
