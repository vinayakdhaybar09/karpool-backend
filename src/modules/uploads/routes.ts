import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { errorResponse, registry } from '../../http/openapi.ts';
import { parse } from '../../http/validate.ts';
import { HttpError } from '../../http/errors.ts';
import { signedInUser } from '../auth/require-auth.ts';
import { SAFE_KEY } from './keys.ts';
import type { UploadService } from './service.ts';

const body = z.object({
  contentType: z.string().max(100).describe('e.g. image/jpeg'),
  sizeBytes: z.number().int().min(0).max(5242880),
  kind: z
    .enum(['profile', 'vehicle'])
    .optional()
    .describe('What it is for. A profile photo is kept at 800 px, a car at 1600. Default: vehicle'),
});
const target = z.object({
  uploadUrl: z.string().describe('Send the file here with PUT'),
  url: z.string().describe('The address to save on the profile or vehicle'),
});

registry.registerPath({
  method: 'post',
  path: '/uploads',
  tags: ['Photos'],
  summary: 'Get an address to upload a photo to',
  description:
    'JPEG, PNG or WebP, 5 MB at most. The file is turned upright, made smaller and stripped of location data when it arrives.',
  security: [{ bearer: [] }],
  request: { body: { required: true, content: { 'application/json': { schema: body } } } },
  responses: {
    200: { description: 'OK', content: { 'application/json': { schema: target } } },
    default: errorResponse,
  },
});

/** The address the phone used to reach this server, so links on it work from the phone. */
export const originOf = (req: { protocol: string; get(name: string): string | undefined }) =>
  `${req.protocol}://${req.get('host')}`;

export function uploadRoutes(uploads: UploadService, requireAuth: RequestHandler): Router {
  const router = Router();
  router.post('/uploads', requireAuth, async (req, res) => {
    const input = parse(body, req.body);
    res.json(await uploads.create(signedInUser(res).user.id, input, originOf(req)));
  });
  // A permanent address, so the app can save it. It sends the browser on to a short-lived one.
  // Names are random and only ever given to people allowed to see the photo.
  router.get('/photos/:name', async (req, res) => {
    const name = String(req.params.name);
    if (!SAFE_KEY.test(name)) throw new HttpError(404, 'This photo is gone.');
    // Kept for 4 minutes, shorter than the 5 the file address lasts, so a list of faces does not
    // ask the server again for every one each time it is drawn.
    res
      .set('Cache-Control', 'private, max-age=240')
      .redirect(302, await uploads.readUrl(name, originOf(req)));
  });
  return router;
}
