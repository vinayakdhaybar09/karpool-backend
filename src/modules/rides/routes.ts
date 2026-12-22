import { Router, type RequestHandler } from 'express';
import { parse } from '../../http/validate.ts';
import { signedInUser } from '../auth/require-auth.ts';
import { newRideSchema, ridePatchSchema, rideQuerySchema } from './schemas.ts';
import type { RideService } from './service.ts';

export function rideRoutes(rides: RideService, requireAuth: RequestHandler): Router {
  const router = Router();
  const me = (res: Parameters<typeof signedInUser>[0]) => signedInUser(res).user.id;

  router.get('/rides', requireAuth, async (req, res) => {
    const { status } = parse(rideQuerySchema, req.query);
    res.json(await rides.list(me(res), status));
  });
  router.post('/rides', requireAuth, async (req, res) => {
    res.json(await rides.create(me(res), parse(newRideSchema, req.body)));
  });
  router.patch('/rides/:id', requireAuth, async (req, res) => {
    const patch = parse(ridePatchSchema, req.body);
    res.json(await rides.update(me(res), String(req.params.id), patch));
  });
  router.delete('/rides/:id', requireAuth, async (req, res) => {
    await rides.cancel(me(res), String(req.params.id));
    res.json({});
  });
  router.get('/rides/:id/affected', requireAuth, async (req, res) => {
    res.json(await rides.affected(me(res), String(req.params.id)));
  });
  return router;
}
