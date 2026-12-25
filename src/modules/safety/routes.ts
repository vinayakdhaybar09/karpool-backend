import { Router, type RequestHandler } from 'express';
import { parse } from '../../http/validate.ts';
import { signedInUser } from '../auth/require-auth.ts';
import { blockBodySchema, reportBodySchema } from './schemas.ts';
import type { SafetyService } from './service.ts';

export function safetyRoutes(safety: SafetyService, requireAuth: RequestHandler): Router {
  const router = Router();
  const me = (res: Parameters<typeof signedInUser>[0]) => signedInUser(res).user.id;

  router.get('/blocks', requireAuth, async (_req, res) => {
    res.json(await safety.blocked(me(res)));
  });
  router.post('/blocks', requireAuth, async (req, res) => {
    await safety.block(me(res), parse(blockBodySchema, req.body).id);
    res.json({});
  });
  router.delete('/blocks/:id', requireAuth, async (req, res) => {
    await safety.unblock(me(res), String(req.params.id));
    res.json({});
  });
  router.post('/reports', requireAuth, async (req, res) => {
    await safety.report(me(res), parse(reportBodySchema, req.body));
    res.json({});
  });
  return router;
}
