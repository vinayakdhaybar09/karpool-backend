import { Router, type RequestHandler } from 'express';
import './schemas.ts';
import { signedInUser } from '../auth/require-auth.ts';
import type { PeopleService } from './service.ts';

export function peopleRoutes(people: PeopleService, requireAuth: RequestHandler): Router {
  const router = Router();
  router.get('/people/:id', requireAuth, async (req, res) => {
    res.json(await people.profile(signedInUser(res).user.id, String(req.params.id)));
  });
  return router;
}
