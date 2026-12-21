import { Router, type RequestHandler } from 'express';
import { signedInUser } from '../auth/require-auth.ts';
import './schemas.ts';
import type { UserService } from './service.ts';

export function userRoutes(users: UserService, requireAuth: RequestHandler): Router {
  const router = Router();
  router.get('/users/me', requireAuth, (_req, res) => {
    res.json(users.toResponse(signedInUser(res).user));
  });
  return router;
}
