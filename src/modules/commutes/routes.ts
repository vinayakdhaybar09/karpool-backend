import { Router, type RequestHandler } from 'express';
import { parse } from '../../http/validate.ts';
import { signedInUser } from '../auth/require-auth.ts';
import { commuteSchema } from './schemas.ts';
import type { CommuteService } from './service.ts';

export function commuteRoutes(commutes: CommuteService, requireAuth: RequestHandler): Router {
  const router = Router();
  router.post('/commutes', requireAuth, async (req, res) => {
    const commute = parse(commuteSchema, req.body);
    res.json(await commutes.save(signedInUser(res).user.id, commute));
  });
  return router;
}
