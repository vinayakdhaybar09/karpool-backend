import { z } from 'zod';
import { errorResponse, registry } from '../../http/openapi.ts';

const ok = z.object({ status: z.literal('ok') });
const okResponse = { description: 'OK', content: { 'application/json': { schema: ok } } };

registry.registerPath({
  method: 'get',
  path: '/health',
  tags: ['Server'],
  summary: 'The process is running',
  responses: { 200: okResponse },
});

registry.registerPath({
  method: 'get',
  path: '/ready',
  tags: ['Server'],
  summary: 'The database answers',
  responses: { 200: okResponse, 503: errorResponse },
});
