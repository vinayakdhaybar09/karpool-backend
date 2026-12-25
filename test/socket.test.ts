import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { createTokens } from '../src/modules/auth/tokens.ts';
import { emptyTables, testConfig, testDatabase } from './helpers.ts';
import { offerTrip, scenario, seatTrip, type Json } from './scenario.ts';

vi.setConfig({ testTimeout: 60_000 });

const s = scenario();
const { db } = s;

beforeAll(() => s.open(undefined, { authWaitMs: 400, pingMs: 300 }));
beforeEach(async () => {
  s.reset();
  await emptyTables(db);
});
afterAll(async () => {
  await s.close();
  await testDatabase().close();
});

type Person = Awaited<ReturnType<typeof s.driver>>;

/** A phone's socket: what it was told, and how it was closed. */
function phone(url = s.socketUrl(), options: ConstructorParameters<typeof WebSocket>[2] = {}) {
  const ws = new WebSocket(url, options);
  const heard: Json[] = [];
  const waiters: ((m: Json) => void)[] = [];
  let closed: { code: number; reason: string } | undefined;
  const closing: ((c: { code: number; reason: string }) => void)[] = [];
  ws.on('message', (data) => {
    const message = JSON.parse(String(data)) as Json;
    const waiter = waiters.shift();
    if (waiter) waiter(message);
    else heard.push(message);
  });
  ws.on('close', (code, reason) => {
    closed = { code, reason: String(reason) };
    closing.forEach((f) => f(closed!));
  });
  ws.on('error', () => {});
  const opened = new Promise<void>((done) => ws.on('open', () => done()));
  const timeout = <T>(what: string, ms = 5000) =>
    new Promise<T>((_, no) => setTimeout(() => no(new Error(`Timed out: ${what}`)), ms));
  return {
    ws,
    heard,
    opened,
    signIn: async (token: string) => {
      await opened;
      ws.send(JSON.stringify({ type: 'auth', token }));
    },
    next: (): Promise<Json> =>
      heard.length
        ? Promise.resolve(heard.shift()!)
        : Promise.race([new Promise<Json>((done) => waiters.push(done)), timeout('a message')]),
    closed: (): Promise<{ code: number; reason: string }> =>
      closed
        ? Promise.resolve(closed)
        : Promise.race([
            new Promise<{ code: number; reason: string }>((d) => closing.push(d)),
            timeout<{ code: number; reason: string }>('a close'),
          ]),
    /** True if nothing arrives for a moment. */
    quiet: async (ms = 300) => {
      await new Promise((done) => setTimeout(done, ms));
      return heard.length === 0 && !closed;
    },
  };
}

const sockets: ReturnType<typeof phone>[] = [];
const connect = (...args: Parameters<typeof phone>) => {
  const p = phone(...args);
  sockets.push(p);
  return p;
};
afterEach(async () => {
  for (const p of sockets.splice(0)) p.ws.terminate();
  // Closed sockets leave the hub.
  await vi.waitFor(() => expect(s.realtime().hub.count()).toBe(0));
});

async function online(person: Person) {
  const p = connect();
  await p.signIn(person.token);
  expect(await p.next()).toEqual({ type: 'ready' });
  return p;
}

async function chatting() {
  const dana = await s.driver();
  const rita = await s.rider();
  const offer = await s.post(dana, offerTrip());
  const seat = await s.post(rita, seatTrip());
  await rita.as('POST', '/ride-requests', { rideId: seat.id, matchId: offer.id });
  const chat = (await rita.as('POST', '/conversations', { rideId: seat.id, matchId: offer.id }))
    .body.id as string;
  return { dana, rita, offer, seat, chat };
}

describe('signing in on the socket', () => {
  it('says ready after a good token in the first message', async () => {
    const dana = await s.driver();
    await online(dana);
    expect(s.realtime().hub.count()).toBe(1);
  });

  it('closes a socket that says nothing, within the time allowed', async () => {
    const p = connect();
    await p.opened;
    expect(await p.closed()).toMatchObject({ code: 4401 });
  });

  it('closes on a first message that is not a sign-in, a bad token, or something unreadable', async () => {
    const dana = await s.driver();
    for (const first of [
      JSON.stringify({ type: 'ping' }),
      JSON.stringify({ type: 'auth' }),
      JSON.stringify({ type: 'auth', token: 'nope' }),
      JSON.stringify({ type: 'auth', token: 12 }),
      JSON.stringify({ type: 'auth', token: `${dana.token}x` }),
    ]) {
      const p = connect();
      await p.opened;
      p.ws.send(first);
      expect((await p.closed()).code, first).toBe(4401);
    }
    const garbage = connect();
    await garbage.opened;
    garbage.ws.send('this is not json');
    expect((await garbage.closed()).code).toBe(4400);
    expect(s.realtime().hub.count()).toBe(0);
  });

  it('does not take the token from the address', async () => {
    const dana = await s.driver();
    const p = connect(`${s.socketUrl()}?token=${dana.token}&access_token=${dana.token}`);
    await p.opened;
    expect(await p.closed()).toMatchObject({ code: 4401 });
    expect(s.realtime().hub.count()).toBe(0);
  });

  it('refuses a token whose session was ended', async () => {
    const dana = await s.driver();
    await dana.as('POST', '/auth/sign-out');
    const p = connect();
    await p.signIn(dana.token);
    expect((await p.closed()).code).toBe(4401);
  });

  it('only answers on /ws', async () => {
    const ws = new WebSocket(s.socketUrl().replace('/ws', '/other'));
    ws.on('error', () => {});
    const status = await new Promise<number | undefined>((done) =>
      ws.on('unexpected-response', (_request, response) => done(response.statusCode)),
    );
    expect(status).toBe(404);
    ws.terminate();
  });

  it('answers a ping', async () => {
    const p = await online(await s.driver());
    p.ws.send(JSON.stringify({ type: 'ping' }));
    expect(await p.next()).toEqual({ type: 'pong' });
  });
});

describe('what the socket delivers', () => {
  it('brings a new message to the other person and to the writer’s own phone', async () => {
    const { dana, rita, chat } = await chatting();
    const onDana = await online(dana);
    const onRita = await online(rita);
    const sent = await rita.as('POST', `/conversations/${chat}/messages`, { text: 'Outside now' });
    expect(await onDana.next()).toEqual({
      type: 'message.new',
      conversationId: chat,
      message: { ...sent.body, mine: false },
    });
    expect(await onRita.next()).toEqual({
      type: 'message.new',
      conversationId: chat,
      message: { ...sent.body, mine: true },
    });
  });

  it('brings a read mark to the reader’s other phones only', async () => {
    const { dana, rita, chat } = await chatting();
    await rita.as('POST', `/conversations/${chat}/messages`, { text: 'Hello' });
    const onDana = await online(dana);
    const onRita = await online(rita);
    await dana.as('POST', `/conversations/${chat}/read`);
    expect(await onDana.next()).toEqual({ type: 'conversation.read', conversationId: chat });
    expect(await onRita.quiet()).toBe(true);
  });

  it('tells a driver about a new request, with nothing in it but "something changed"', async () => {
    const dana = await s.driver();
    const rita = await s.rider();
    const offer = await s.post(dana, offerTrip());
    const seat = await s.post(rita, seatTrip());
    const onDana = await online(dana);
    await rita.as('POST', '/ride-requests', { rideId: seat.id, matchId: offer.id });
    expect(await onDana.next()).toEqual({ type: 'notification.new' });
    expect(await onDana.next()).toEqual({ type: 'ride.changed', rideId: offer.id });
  });

  it('brings nothing to a person who is not in the chat', async () => {
    const { rita, chat } = await chatting();
    const stranger = await online(await s.rider('Sam', 'Stranger'));
    await rita.as('POST', `/conversations/${chat}/messages`, { text: 'Private' });
    expect(await stranger.quiet()).toBe(true);
  });

  it('reaches every phone a person has open', async () => {
    const { dana, rita, chat } = await chatting();
    const first = await online(dana);
    const second = await online(dana);
    await rita.as('POST', `/conversations/${chat}/messages`, { text: 'Hi' });
    expect((await first.next()).type).toBe('message.new');
    expect((await second.next()).type).toBe('message.new');
  });

  it('stops when the phone closes the socket', async () => {
    const { dana, rita, chat } = await chatting();
    const onDana = await online(dana);
    onDana.ws.close();
    await onDana.closed();
    await vi.waitFor(() => expect(s.realtime().hub.count()).toBe(0));
    expect((await rita.as('POST', `/conversations/${chat}/messages`, { text: 'Hi' })).status).toBe(
      200,
    );
  });
});

describe('ending a socket', () => {
  it('signing out closes that session’s socket and leaves other people’s open', async () => {
    const dana = await s.driver();
    const rita = await s.rider();
    const onDana = await online(dana);
    const onRita = await online(rita);
    expect((await dana.as('POST', '/auth/sign-out')).status).toBe(200);
    expect(await onDana.closed()).toMatchObject({ code: 4401, reason: 'Signed out' });
    expect(await onRita.quiet()).toBe(true);
    expect(s.realtime().hub.count()).toBe(1);
  });

  it('closes when the access token runs out, so that the app signs in again with a fresh one', async () => {
    const dana = await s.driver();
    const sessionId = JSON.parse(
      Buffer.from(dana.token.split('.')[1]!, 'base64url').toString(),
    ).sid;
    // A token with three seconds left, by the same clock the server uses.
    const shortLived = await createTokens(testConfig.JWT_SECRET, 0.05, s.now).signAccess({
      userId: dana.id,
      sessionId,
    });
    const p = connect();
    await p.signIn(shortLived);
    expect(await p.next()).toEqual({ type: 'ready' });
    const started = Date.now();
    const closed = await p.closed();
    expect(closed.code).toBe(4401);
    expect(Date.now() - started).toBeGreaterThan(1500);
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it('drops a phone that stops answering pings', async () => {
    const dana = await s.driver();
    // A phone that lost its connection: it never answers.
    const p = connect(s.socketUrl(), { autoPong: false });
    await p.signIn(dana.token);
    expect(await p.next()).toEqual({ type: 'ready' });
    expect((await p.closed()).code).toBeDefined();
    await vi.waitFor(() => expect(s.realtime().hub.count()).toBe(0));
  });

  it('keeps a phone that answers pings', async () => {
    const p = await online(await s.driver());
    await new Promise((done) => setTimeout(done, 1000));
    expect(s.openSockets()).toBe(1);
    expect(await p.quiet(100)).toBe(true);
  });

  it('closes a socket that sends too much, or messages that are too large', async () => {
    const flood = await online(await s.driver());
    for (let i = 0; i < 30; i += 1) flood.ws.send(JSON.stringify({ type: 'ping' }));
    expect((await flood.closed()).code).toBe(4429);

    const big = await online(await s.rider());
    big.ws.send('x'.repeat(10_000));
    expect((await big.closed()).code).toBe(1009);
  });
});
