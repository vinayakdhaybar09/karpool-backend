import { Router, type RequestHandler } from 'express';
import { parse } from '../../http/validate.ts';
import { signedInUser } from '../auth/require-auth.ts';
import { pageQuerySchema, sendBodySchema, startBodySchema } from './schemas.ts';
import type { ChatService } from './service.ts';

export function chatRoutes(chat: ChatService, requireAuth: RequestHandler): Router {
  const router = Router();
  const me = (res: Parameters<typeof signedInUser>[0]) => signedInUser(res).user.id;

  router.get('/conversations', requireAuth, async (_req, res) => {
    res.json(await chat.list(me(res)));
  });
  router.post('/conversations', requireAuth, async (req, res) => {
    const { rideId, matchId } = parse(startBodySchema, req.body);
    res.json(await chat.start(me(res), rideId, matchId));
  });
  router.get('/conversations/:id/messages', requireAuth, async (req, res) => {
    const { before, limit } = parse(pageQuerySchema, req.query);
    res.json(await chat.messages(me(res), String(req.params.id), { before, limit }));
  });
  router.post('/conversations/:id/messages', requireAuth, async (req, res) => {
    const { text, clientId } = parse(sendBodySchema, req.body);
    res.json(await chat.send(me(res), String(req.params.id), text, clientId));
  });
  router.post('/conversations/:id/read', requireAuth, async (req, res) => {
    await chat.markRead(me(res), String(req.params.id));
    res.json({});
  });
  return router;
}
