import { z } from 'zod';
import { errorResponse, registry } from '../../http/openapi.ts';

export const blockBodySchema = z.object({ id: z.string().max(100) }).openapi('Block');
export const reportBodySchema = z
  .object({
    id: z.string().max(100).describe('The person reported'),
    reason: z.enum(['payment', 'abuse', 'no-show', 'unsafe', 'other']),
    details: z.string().trim().max(500, 'Keep the details under 500 characters.').optional(),
  })
  .openapi('Report');
export const blockedPersonSchema = z
  .object({ id: z.string(), name: z.string(), company: z.string().optional() })
  .openapi('BlockedPerson');

const json = (schema: z.ZodType) => ({ content: { 'application/json': { schema } } });
const byId = z.object({ id: z.string() });

function path(
  method: 'get' | 'post' | 'delete',
  url: string,
  summary: string,
  reply: z.ZodType,
  request: { params?: z.ZodObject; body?: z.ZodType } = {},
) {
  registry.registerPath({
    method,
    path: url,
    tags: ['Safety'],
    summary,
    security: [{ bearer: [] }],
    request: {
      ...(request.params && { params: request.params }),
      ...(request.body && { body: { required: true, ...json(request.body) } }),
    },
    responses: { 200: { description: 'OK', ...json(reply) }, default: errorResponse },
  });
}

path('get', '/blocks', 'People you have blocked', z.array(blockedPersonSchema));
path('post', '/blocks', 'Block someone', z.object({}), { body: blockBodySchema });
path('delete', '/blocks/{id}', 'Unblock someone', z.object({}), { params: byId });
path('post', '/reports', 'Report someone to the safety team', z.object({}), {
  body: reportBodySchema,
});

export type ReportBody = z.infer<typeof reportBodySchema>;
