import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { errorResponse, registry } from '../../http/openapi.ts';
import { parse } from '../../http/validate.ts';
import { signedInUser } from '../auth/require-auth.ts';
import type { ReferralService } from './service.ts';

const redeemBody = z.object({ code: z.string().trim().min(1).max(20) });
const redeemReply = z.object({ valid: z.boolean() });
const me = z.object({
  code: z.string(),
  joined: z.number().int(),
  milestones: z.array(z.object({ friends: z.number().int(), weeks: z.number().int() })),
});

const ok = (schema: z.ZodType) => ({
  200: { description: 'OK', content: { 'application/json': { schema } } },
  default: errorResponse,
});

registry.registerPath({
  method: 'post',
  path: '/referrals/redeem',
  tags: ['Referrals'],
  summary: "Use a friend's invite code during onboarding",
  security: [{ bearer: [] }],
  request: { body: { required: true, content: { 'application/json': { schema: redeemBody } } } },
  responses: ok(redeemReply),
});
registry.registerPath({
  method: 'get',
  path: '/referrals/me',
  tags: ['Payments'],
  summary: 'Your referral code and reward progress',
  security: [{ bearer: [] }],
  responses: ok(me),
});

export function referralRoutes(referrals: ReferralService, requireAuth: RequestHandler): Router {
  const router = Router();
  router.get('/referrals/me', requireAuth, async (_req, res) => {
    res.json(await referrals.me(signedInUser(res).user.id));
  });
  router.post('/referrals/redeem', requireAuth, async (req, res) => {
    const { code } = parse(redeemBody, req.body);
    res.json({ valid: await referrals.redeem(signedInUser(res).user.id, code) });
  });
  return router;
}
