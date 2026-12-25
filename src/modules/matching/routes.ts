import { Router, type RequestHandler } from 'express';
import { parse } from '../../http/validate.ts';
import { signedInUser } from '../auth/require-auth.ts';
import { matchQuerySchema } from './schemas.ts';
import type { MatchingService } from './service.ts';

export function matchingRoutes(matching: MatchingService, requireAuth: RequestHandler): Router {
  const router = Router();
  const me = (res: Parameters<typeof signedInUser>[0]) => signedInUser(res).user.id;

  router.get('/rides/:rideId/matches', requireAuth, async (req, res) => {
    const { poolType } = parse(matchQuerySchema, req.query);
    res.json(await matching.matches(me(res), String(req.params.rideId), poolType));
  });
  router.get('/rides/:rideId/matches/pools', requireAuth, async (req, res) => {
    res.json(await matching.pools(me(res), String(req.params.rideId)));
  });
  return router;
}
