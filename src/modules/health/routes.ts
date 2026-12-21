import { Router } from 'express';
import { HttpError } from '../../http/errors.ts';
import './schemas.ts';

export function healthRoutes(ping: () => Promise<void>): Router {
  const router = Router();
  router.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });
  router.get('/ready', async (req, res) => {
    try {
      await ping();
    } catch (error) {
      req.log.warn({ errorCode: (error as { code?: string }).code }, 'Database is not reachable');
      throw new HttpError(503, 'The server is not ready. Please try again shortly.');
    }
    res.json({ status: 'ok' });
  });
  return router;
}
