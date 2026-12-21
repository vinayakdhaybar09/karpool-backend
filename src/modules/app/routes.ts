import { Router } from 'express';
import { z } from 'zod';
import { errorResponse, registry } from '../../http/openapi.ts';

const configSchema = z.object({ minVersion: z.string() });

registry.registerPath({
  method: 'get',
  path: '/app/config',
  tags: ['App'],
  summary: 'The oldest app version still supported',
  responses: {
    200: { description: 'OK', content: { 'application/json': { schema: configSchema } } },
    default: errorResponse,
  },
});

export function appConfigRoutes(minVersion: string): Router {
  const router = Router();
  router.get('/app/config', (_req, res) => {
    res.json({ minVersion });
  });
  return router;
}
