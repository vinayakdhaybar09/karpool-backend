import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import type { ApiDocument } from '../src/http/openapi.ts';
import { contractDifferences } from '../src/modules/contract/compare.ts';
import { operationsOf, readAppContract, type Contract } from '../src/modules/contract/contract.ts';
import { dependencies, serve, testConfig } from './helpers.ts';

const app = readAppContract();

let api: Awaited<ReturnType<typeof serve>>;
beforeAll(async () => {
  api = await serve();
});
afterAll(() => api.close());

describe('parts not built yet', () => {
  it('answers every app operation', async () => {
    for (const { method, path } of operationsOf(app)) {
      const res = await api.request(path.replace(/\{[^}]+\}/g, 'abc'), {
        method: method.toUpperCase(),
      });
      // Built ones refuse an empty, signed-out call; the rest are stand-ins.
      expect([200, 400, 401, 501], `${method} ${path}`).toContain(res.status);
    }
  });

  it('gives lists as [] and the rest as 501', async () => {
    expect(await (await api.request('/rides?status=upcoming')).json()).toEqual([]);
    const res = await api.request('/users/me/details', { method: 'PATCH' });
    expect(res.status).toBe(501);
    expect(await res.json()).toEqual({ status: 501, message: 'This part is not built yet.' });
  });

  it('will not start in production while any are left', () => {
    expect(() =>
      createApp({ ...dependencies(), config: { ...testConfig, NODE_ENV: 'production' } }),
    ).toThrow(/not built yet/);
  });
});

describe('contract comparison', () => {
  type Object_ = Record<string, unknown>;
  const operation = (request: Object_, response: Object_) => ({
    requestBody: { content: { 'application/json': { schema: request } } },
    responses: { '200': { content: { 'application/json': { schema: response } } } },
  });
  const object = (properties: Object_, required: string[] = []) => ({
    type: 'object',
    properties,
    required,
  });
  const text = { type: 'string' };
  const contract = {
    paths: {
      '/things/{id}': {
        post: operation(
          object({ name: text }),
          object({ id: text, mood: { enum: ['a', 'b'] } }, ['id']),
        ),
      },
    },
  } as Contract;
  const server = (request: Object_, response: Object_) =>
    ({
      paths: { '/things/{thingId}': { post: operation(request, response) } },
    }) as unknown as ApiDocument;

  it('accepts extra optional fields', () => {
    const fine = server(
      object({ name: text, note: text }),
      object({ id: text, mood: { type: 'string', enum: ['a'] }, extra: text }, ['id', 'extra']),
    );
    expect(contractDifferences(contract, fine).breaking).toEqual([]);
  });

  it('lists a missing optional reply field without failing on it', () => {
    const early = server(object({ name: text }), object({ id: text }, ['id']));
    expect(contractDifferences(contract, early)).toEqual({
      breaking: [],
      notSent: [expect.stringContaining('response.mood')],
    });
  });

  it('reports what would break the app', () => {
    const broken = server(
      object({ name: { type: 'number' }, note: text }, ['note']),
      object({ id: { type: ['string', 'null'] }, mood: { type: 'string' } }),
    );
    const found = contractDifferences(contract, broken).breaking.join('\n');
    expect(found).toContain('request.name: string is not accepted');
    expect(found).toContain('request.note: is required');
    expect(found).toContain('response.id: null is not accepted');
    expect(found).toContain('response.id: may be left out');
    expect(found).toContain('response.mood: allows other values');
  });
});
