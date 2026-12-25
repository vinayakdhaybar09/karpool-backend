import type { Server } from 'node:http';
import { WebSocketServer, type WebSocket } from 'ws';
import type { Hub } from './hub.ts';

export interface Who {
  userId: string;
  sessionId: string;
  /** When the access token stops working. The socket closes then, and the app signs in again. */
  expiresAt: Date;
}

export interface SocketOptions {
  hub: Hub;
  authenticate: (accessToken: string) => Promise<Who>;
  now?: () => Date;
  /** How long a new socket may take to sign in. */
  authWaitMs?: number;
  pingMs?: number;
}

/** What the app may say: a few words. Anything longer is not the app. */
const MAX_PAYLOAD = 4096;
const MAX_MESSAGES = 20;
const RATE_WINDOW_MS = 10_000;
/** setTimeout cannot wait longer than this. */
const LONGEST_TIMER = 2 ** 31 - 1;

/**
 * The socket at /ws on the same port. The app's first message is {"type":"auth","token":"..."}:
 * the token is never in the address, where logs would keep it. Afterwards the server only sends
 * events; sending a message stays on REST, so there is one code path and retrying is safe.
 */
export function attachSocket(server: Server, options: SocketOptions) {
  const { hub, authenticate, now = () => new Date() } = options;
  const authWaitMs = options.authWaitMs ?? 5000;
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_PAYLOAD });
  const alive = new WeakMap<WebSocket, boolean>();

  server.on('upgrade', (request, socket, head) => {
    const path = new URL(request.url ?? '/', 'http://localhost').pathname;
    if (path !== '/ws') {
      socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => wss.emit('connection', ws, request));
  });

  wss.on('connection', (ws: WebSocket) => {
    alive.set(ws, true);
    let signedIn = false;
    let checking = false;
    let stop: (() => void) | undefined;
    let expiry: NodeJS.Timeout | undefined;
    const recent: number[] = [];
    const sendJson = (event: object) => {
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(event));
    };
    const waiting = setTimeout(() => ws.close(4401, 'Sign in first'), authWaitMs);

    ws.on('pong', () => alive.set(ws, true));
    ws.on('error', () => ws.terminate());
    ws.on('close', () => {
      clearTimeout(waiting);
      clearTimeout(expiry);
      stop?.();
    });

    ws.on('message', (raw) => {
      // Too many messages is a broken or hostile client, not a busy person.
      const time = Date.now();
      recent.push(time);
      while (recent.length && recent[0]! < time - RATE_WINDOW_MS) recent.shift();
      if (recent.length > MAX_MESSAGES) {
        ws.close(4429, 'Too many messages');
        return;
      }
      let message: { type?: unknown; token?: unknown };
      try {
        message = JSON.parse(String(raw)) as typeof message;
      } catch {
        ws.close(4400, 'Not understood');
        return;
      }
      if (signedIn) {
        if (message.type === 'ping') sendJson({ type: 'pong' });
        return;
      }
      if (message.type !== 'auth' || typeof message.token !== 'string' || checking) {
        ws.close(4401, 'Sign in first');
        return;
      }
      checking = true;
      authenticate(message.token).then(
        (who) => {
          if (ws.readyState !== ws.OPEN) return;
          clearTimeout(waiting);
          signedIn = true;
          stop = hub.add(who.userId, {
            sessionId: who.sessionId,
            send: sendJson,
            close: (code, reason) => ws.close(code, reason),
          });
          const left = who.expiresAt.getTime() - now().getTime();
          expiry = setTimeout(
            () => ws.close(4401, 'Your session expired. Sign in again.'),
            Math.min(Math.max(left, 0), LONGEST_TIMER),
          );
          sendJson({ type: 'ready' });
        },
        () => ws.close(4401, 'Please sign in again.'),
      );
    });
  });

  // A phone that lost its connection never says goodbye. Ask, and drop whoever does not answer.
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (alive.get(ws) === false) {
        ws.terminate();
        continue;
      }
      alive.set(ws, false);
      ws.ping();
    }
  }, options.pingMs ?? 30_000);
  heartbeat.unref();

  return {
    close(): Promise<void> {
      clearInterval(heartbeat);
      for (const ws of wss.clients) ws.terminate();
      return new Promise((done) => wss.close(() => done()));
    },
    /** For tests: how many sockets are open. */
    open: () => wss.clients.size,
  };
}

export type SocketServer = ReturnType<typeof attachSocket>;
