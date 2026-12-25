import { Router, type RequestHandler } from 'express';
import { parse } from '../../http/validate.ts';
import { signedInUser } from '../auth/require-auth.ts';
import { ratingBodySchema } from './schemas.ts';
import type { RatingService } from './service.ts';

export function ratingRoutes(ratings: RatingService, requireAuth: RequestHandler): Router {
  const router = Router();
  router.post('/ride-requests/:id/rating', requireAuth, async (req, res) => {
    const { stars } = parse(ratingBodySchema, req.body);
    await ratings.rate(signedInUser(res).user.id, String(req.params.id), stars);
    res.json({});
  });
  return router;
}
