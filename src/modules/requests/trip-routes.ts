import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { errorResponse, registry } from '../../http/openapi.ts';
import { signedInUser } from '../auth/require-auth.ts';
import type { TripService } from './trips.ts';

for (const [action, summary] of [
  ['start', 'The driver starts the ride'],
  ['end', 'The driver ends the ride'],
] as const) {
  registry.registerPath({
    method: 'post',
    path: `/rides/{id}/${action}`,
    tags: ['Ride day'],
    summary,
    security: [{ bearer: [] }],
    request: { params: z.object({ id: z.string() }) },
    responses: {
      200: { description: 'OK', content: { 'application/json': { schema: z.object({}) } } },
      default: errorResponse,
    },
  });
}

export function tripRoutes(trips: TripService, requireAuth: RequestHandler): Router {
  const router = Router();
  for (const action of ['start', 'end'] as const) {
    router.post(`/rides/:id/${action}`, requireAuth, async (req, res) => {
      await trips[action](signedInUser(res).user.id, String(req.params.id));
      res.json({});
    });
  }
  return router;
}
