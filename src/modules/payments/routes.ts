import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { errorResponse, registry } from '../../http/openapi.ts';
import { parse } from '../../http/validate.ts';
import { signedInUser } from '../auth/require-auth.ts';
import type { PaymentService } from './service.ts';

const planBody = z.object({ planId: z.string().max(50) });
const quote = z.object({
  plan: z.number().int().describe('US cents'),
  save: z.number().int().describe('US cents'),
  tax: z.number().int().nullable().describe('US cents. null: tax is added at checkout'),
  total: z.number().int().describe('US cents: plan - save, before tax'),
});
const session = z.object({ url: z.string().describe('The payment page to open in the browser') });
const transaction = z.object({
  id: z.string(),
  kind: z.enum(['purchase', 'free-weeks']),
  weeks: z.number().int(),
  amount: z.number().int().nullable().describe('US cents paid; null for free weeks'),
  at: z.iso.datetime(),
});

const body = (schema: z.ZodType) => ({
  required: true,
  content: { 'application/json': { schema } },
});
const ok = (schema: z.ZodType) => ({
  200: { description: 'OK', content: { 'application/json': { schema } } },
  default: errorResponse,
});

registry.registerPath({
  method: 'post',
  path: '/checkout/quote',
  tags: ['Payments'],
  summary: 'Price breakdown for a plan',
  security: [{ bearer: [] }],
  request: { body: body(planBody) },
  responses: ok(quote),
});
registry.registerPath({
  method: 'post',
  path: '/subscriptions/checkout',
  tags: ['Payments'],
  summary: 'Start a checkout to buy or extend Prime',
  security: [{ bearer: [] }],
  request: { body: body(planBody) },
  responses: ok(session),
});
registry.registerPath({
  method: 'get',
  path: '/transactions',
  tags: ['Payments'],
  summary: 'What you bought and the free weeks you earned',
  security: [{ bearer: [] }],
  responses: ok(z.array(transaction)),
});
registry.registerPath({
  method: 'get',
  path: '/checkout/done',
  tags: ['Payments'],
  summary: 'A web page that says to go back to the app',
  request: { query: z.object({ status: z.string().optional() }) },
  responses: { 200: { description: 'HTML', content: { 'text/html': { schema: z.string() } } } },
});

const MESSAGES: Record<string, [string, string]> = {
  paid: ['Payment received', 'Thank you. Go back to the Karpool app: your Prime is on.'],
  declined: ['Payment declined', 'Nothing was charged. Go back to the Karpool app to try again.'],
  closed: ['This checkout is closed', 'Go back to the Karpool app and start the purchase again.'],
};

export function paymentRoutes(payments: PaymentService, requireAuth: RequestHandler): Router {
  const router = Router();
  const me = (res: Parameters<typeof signedInUser>[0]) => signedInUser(res).user.id;

  router.post('/checkout/quote', requireAuth, async (req, res) => {
    res.json(await payments.quote(parse(planBody, req.body).planId));
  });
  router.post('/subscriptions/checkout', requireAuth, async (req, res) => {
    // The phone's own way of reaching this server, so the page opens on the same Wi-Fi.
    const origin = `${req.protocol}://${req.get('host')}`;
    res.json(await payments.checkout(me(res), parse(planBody, req.body).planId, origin));
  });
  router.get('/transactions', requireAuth, async (_req, res) => {
    res.json(await payments.transactions(me(res)));
  });
  // Where a provider sends the person afterwards. Says nothing about whose payment it was.
  router.get('/checkout/done', (req, res) => {
    const [title, text] = MESSAGES[String(req.query.status)] ?? MESSAGES.closed!;
    res
      .type('html')
      .send(
        `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title><style>body{font-family:-apple-system,system-ui,sans-serif;padding:32px;text-align:center;color:#17171a}p{color:#55555c}</style></head><body><h1>${title}</h1><p>${text}</p></body></html>`,
      );
  });
  return router;
}
