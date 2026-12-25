import { Router, type RequestHandler } from 'express';
import { parse } from '../../http/validate.ts';
import { signedInUser } from '../auth/require-auth.ts';
import { sendBodySchema } from './schemas.ts';
import type { RequestService } from './service.ts';

export function requestRoutes(requests: RequestService, requireAuth: RequestHandler): Router {
  const router = Router();
  const me = (res: Parameters<typeof signedInUser>[0]) => signedInUser(res).user.id;

  router.post('/ride-requests', requireAuth, async (req, res) => {
    const { rideId, matchId } = parse(sendBodySchema, req.body);
    res.json(await requests.send(me(res), rideId, matchId));
  });
  for (const action of ['accept', 'decline', 'withdraw', 'cancel'] as const) {
    router.post(`/ride-requests/:id/${action}`, requireAuth, async (req, res) => {
      await requests[action](me(res), String(req.params.id));
      res.json({});
    });
  }
  router.get('/rides/:rideId/requests', requireAuth, async (req, res) => {
    res.json(await requests.list(me(res), String(req.params.rideId)));
  });
  router.get('/rides/:rideId/people', requireAuth, async (req, res) => {
    res.json(await requests.people(me(res), String(req.params.rideId)));
  });
  return router;
}
