import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp, type AppDependencies } from '../src/app.ts';
import { createLogger } from '../src/http/logging.ts';

export async function serve(overrides: Partial<AppDependencies> = {}) {
  const app = createApp({
    config: { NODE_ENV: 'test' },
    logger: createLogger('silent'),
    pingDatabase: async () => {},
    ...overrides,
  });
  const server = createServer(app);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  return {
    request: (path: string, init?: RequestInit) => fetch(`http://127.0.0.1:${port}${path}`, init),
    close: () => new Promise<void>((done) => void server.close(() => done())),
  };
}
