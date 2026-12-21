import { Router, type RequestHandler } from 'express';
import { parse } from '../../http/validate.ts';
import { signedInUser } from '../auth/require-auth.ts';
import { companyQuerySchema, sendEmailCodeSchema, verifyEmailSchema } from './schemas.ts';
import type { WorkEmailService } from './service.ts';

export function companyRoutes(service: WorkEmailService, requireAuth: RequestHandler): Router {
  const router = Router();
  router.get('/companies', requireAuth, async (req, res) => {
    const { q } = parse(companyQuerySchema, req.query);
    res.json(await service.search(q?.trim() ?? ''));
  });
  router.post('/work-email/send-code', requireAuth, async (req, res) => {
    const { email } = parse(sendEmailCodeSchema, req.body);
    res.json(await service.sendCode(signedInUser(res).user.id, email));
  });
  router.post('/work-email/verify', requireAuth, async (req, res) => {
    const { email, code } = parse(verifyEmailSchema, req.body);
    res.json(await service.verify(signedInUser(res).user.id, email, code));
  });
  return router;
}
