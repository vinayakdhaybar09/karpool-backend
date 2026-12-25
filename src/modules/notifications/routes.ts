import { Router, type RequestHandler } from 'express';
import './schemas.ts';
import { signedInUser } from '../auth/require-auth.ts';
import type { NotificationService } from './service.ts';

export function notificationRoutes(
  notifications: NotificationService,
  requireAuth: RequestHandler,
  now: () => Date,
): Router {
  const router = Router();
  router.get('/notifications', requireAuth, async (_req, res) => {
    res.json(await notifications.list(signedInUser(res).user.id));
  });
  router.post('/notifications/read', requireAuth, async (_req, res) => {
    await notifications.markAllRead(signedInUser(res).user.id, now());
    res.json({});
  });
  return router;
}
