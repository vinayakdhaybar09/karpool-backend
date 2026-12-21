import { Router, type RequestHandler } from 'express';
import { parse } from '../../http/validate.ts';
import { signedInUser } from '../auth/require-auth.ts';
import { detailsPatchSchema } from './details.ts';
import { profileUpdateSchema } from './schemas.ts';
import type { UserService } from './service.ts';

export function userRoutes(users: UserService, requireAuth: RequestHandler): Router {
  const router = Router();
  router.get('/users/me', requireAuth, async (_req, res) => {
    res.json(await users.response(signedInUser(res).user.id));
  });
  router.patch('/users/me', requireAuth, async (req, res) => {
    const update = parse(profileUpdateSchema, req.body);
    res.json(await users.update(signedInUser(res).user, update));
  });
  router.patch('/users/me/details', requireAuth, async (req, res) => {
    const patch = parse(detailsPatchSchema, req.body);
    await users.updateDetails(signedInUser(res).user.id, patch);
    res.json({});
  });
  router.delete('/users/me', requireAuth, async (_req, res) => {
    await users.deleteAccount(signedInUser(res).user);
    res.json({});
  });
  return router;
}
