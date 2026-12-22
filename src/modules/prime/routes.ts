import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { errorResponse, registry } from '../../http/openapi.ts';
import { signedInUser } from '../auth/require-auth.ts';
import type { PrimeService } from './service.ts';

const plan = z
  .object({
    id: z.string(),
    name: z.string(),
    weeks: z.number().int(),
    price: z.number().int(),
    discount: z.number().int(),
  })
  .openapi('Plan');

const subscription = z.object({
  access: z.object({ allowed: z.boolean(), note: z.string() }),
  subscription: z
    .object({
      planId: z.string(),
      name: z.string(),
      weeks: z.number().int(),
      endsAt: z.iso.datetime(),
    })
    .nullable(),
});

function get(path: string, summary: string, reply: z.ZodType) {
  registry.registerPath({
    method: 'get',
    path,
    tags: ['Prime'],
    summary,
    security: [{ bearer: [] }],
    responses: {
      200: { description: 'OK', content: { 'application/json': { schema: reply } } },
      default: errorResponse,
    },
  });
}

get('/subscriptions/plans', 'Prime plans', z.array(plan));
get('/subscriptions/me', 'Access and the current plan', subscription);

export function primeRoutes(prime: PrimeService, requireAuth: RequestHandler): Router {
  const router = Router();
  router.get('/subscriptions/plans', requireAuth, async (_req, res) => {
    res.json(await prime.plans());
  });
  router.get('/subscriptions/me', requireAuth, async (_req, res) => {
    res.json(await prime.subscription(signedInUser(res).user.id));
  });
  return router;
}
