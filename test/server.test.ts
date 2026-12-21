import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase } from '../src/db/client.ts';
import { createLogger } from '../src/http/logging.ts';
import { testDatabaseUrl } from './database-url.ts';
import { serve, testConfig } from './helpers.ts';

let api: Awaited<ReturnType<typeof serve>>;
beforeAll(async () => {
  api = await serve();
});
afterAll(() => api.close());

const json = (body: string) => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body,
});

describe('health and readiness', () => {
  it('reports ready with a real database that has PostGIS', async () => {
    const database = createDatabase(testDatabaseUrl());
    const live = await serve({ pingDatabase: database.ping });
    try {
      const res = await live.request('/ready');
      expect(res.status).toBe(200);
      const found = await database.orm.execute('select postgis_version() as version');
      expect(found.rows[0]?.version).toMatch(/^3\./);
    } finally {
      await live.close();
      await database.close();
    }
  });

  it('stays healthy but not ready when the database does not answer', async () => {
    // Nothing listens on port 1.
    const database = createDatabase('postgres://nobody:nothing@127.0.0.1:1/none');
    const down = await serve({ pingDatabase: database.ping });
    try {
      expect((await down.request('/health')).status).toBe(200);
      const res = await down.request('/ready');
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ status: 503, message: expect.any(String) });
    } finally {
      await down.close();
      await database.close();
    }
  });
});

describe('errors', () => {
  it('answers an unknown path', async () => {
    const res = await api.request('/nope');
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ status: 404, message: expect.any(String) });
  });

  it('answers bad JSON', async () => {
    const res = await api.request('/reports', json('{"reason":'));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ status: 400, message: expect.any(String) });
  });

  it('refuses a body over 1 MB', async () => {
    const res = await api.request('/reports', json(JSON.stringify('x'.repeat(1_100_000))));
    expect(res.status).toBe(413);
  });

  it('hides the details of an unexpected error and logs no values', async () => {
    const lines: string[] = [];
    const broken = await serve({
      logger: createLogger('info', { write: (line: string) => void lines.push(line) }),
      pingDatabase: () => Promise.reject(new Error('secret detail')),
    });
    try {
      await broken.request('/ready?lat=37.77&phone=%2B14155550123', {
        headers: { authorization: 'Bearer top-secret-token' },
      });
      const log = lines.join('');
      expect(log).toContain('"path":"/ready"');
      for (const secret of ['37.77', '5550123', 'top-secret-token', 'secret detail']) {
        expect(log).not.toContain(secret);
      }
    } finally {
      await broken.close();
    }
  });
});

describe('documents', () => {
  it('serves the OpenAPI document', async () => {
    const res = await api.request('/openapi.json');
    const document = (await res.json()) as { paths: object };
    expect(Object.keys(document.paths)).toEqual(expect.arrayContaining(['/health', '/ready']));
  });

  it('shows /docs only in development', async () => {
    expect((await api.request('/docs/')).status).toBe(404);
    const dev = await serve({ config: { ...testConfig, NODE_ENV: 'development' } });
    try {
      expect((await dev.request('/docs/')).status).toBe(200);
    } finally {
      await dev.close();
    }
  });
});
