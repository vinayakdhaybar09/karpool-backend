import { Router, type RequestHandler } from 'express';
import { parse } from '../../http/validate.ts';
import { signedInUser } from './require-auth.ts';
import { refreshSchema, sendCodeSchema, verifyCodeSchema } from './schemas.ts';
import type { AuthService } from './service.ts';

export function authRoutes(auth: AuthService, requireAuth: RequestHandler): Router {
  const router = Router();
  router.post('/auth/otp/send', async (req, res) => {
    const { phone } = parse(sendCodeSchema, req.body);
    res.json(await auth.sendCode(phone, req.ip ?? ''));
  });
  router.post('/auth/otp/verify', async (req, res) => {
    const { phone, code } = parse(verifyCodeSchema, req.body);
    res.json(await auth.signIn(phone, code, req.ip ?? ''));
  });
  router.post('/auth/refresh', async (req, res) => {
    const { refreshToken } = parse(refreshSchema, req.body);
    res.json(await auth.refresh(refreshToken));
  });
  router.post('/auth/sign-out', requireAuth, async (_req, res) => {
    await auth.signOut(signedInUser(res).sessionId);
    res.json({});
  });
  return router;
}
