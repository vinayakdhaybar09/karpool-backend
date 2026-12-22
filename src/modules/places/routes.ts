import { Router, type RequestHandler } from 'express';
import { parse } from '../../http/validate.ts';
import { signedInUser } from '../auth/require-auth.ts';
import { pointSchema, routeRequestSchema, searchQuerySchema } from './schemas.ts';
import type { PlacesService } from './service.ts';

export function placeRoutes(places: PlacesService, requireAuth: RequestHandler): Router {
  const router = Router();
  const me = (res: Parameters<typeof signedInUser>[0]) => signedInUser(res).user.id;

  router.get('/places/search', requireAuth, async (req, res) => {
    const { q, lat, lon } = parse(searchQuerySchema, req.query);
    const near =
      lat === undefined || lon === undefined ? undefined : { latitude: lat, longitude: lon };
    res.json(await places.search(me(res), q ?? '', near));
  });
  router.get('/places/recent', requireAuth, async (_req, res) => {
    res.json(await places.recent(me(res)));
  });
  router.get('/places/saved', requireAuth, async (_req, res) => {
    res.json(await places.saved(me(res)));
  });
  router.post('/places/reverse', requireAuth, async (req, res) => {
    res.json(await places.reverse(me(res), parse(pointSchema, req.body)));
  });
  router.post('/routes', requireAuth, async (req, res) => {
    const { from, to, via } = parse(routeRequestSchema, req.body);
    res.json(await places.routes(me(res), [from, ...via, to]));
  });
  return router;
}
