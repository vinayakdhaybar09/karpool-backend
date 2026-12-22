import { z } from 'zod';
import { errorResponse, registry } from '../../http/openapi.ts';
import { placeSchema } from '../commutes/schemas.ts';

const latitude = z.coerce.number().min(-90).max(90);
const longitude = z.coerce.number().min(-180).max(180);

export const searchQuerySchema = z.object({
  q: z.string().trim().max(100).optional(),
  lat: latitude.optional(),
  lon: longitude.optional(),
});
export const pointSchema = z
  .object({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180) })
  .openapi('Point');
export const routeRequestSchema = z.object({
  from: placeSchema,
  to: placeSchema,
  via: z.array(placeSchema).max(5).default([]),
});

const routeSchema = z
  .object({
    id: z.string(),
    distanceM: z.number(),
    durationS: z.number(),
    via: z.string(),
    path: z.array(pointSchema),
    routeToken: z.string(),
    sample: z.boolean().optional(),
  })
  .openapi('Route');

const json = (schema: z.ZodType) => ({ content: { 'application/json': { schema } } });

function path(
  method: 'get' | 'post',
  url: string,
  summary: string,
  reply: z.ZodType,
  request: { query?: z.ZodObject; body?: z.ZodType } = {},
) {
  registry.registerPath({
    method,
    path: url,
    tags: ['Places'],
    summary,
    security: [{ bearer: [] }],
    request: {
      ...(request.query && { query: request.query }),
      ...(request.body && { body: { required: true, ...json(request.body) } }),
    },
    responses: { 200: { description: 'OK', ...json(reply) }, default: errorResponse },
  });
}

path('get', '/places/search', 'Search places', z.array(placeSchema), { query: searchQuerySchema });
path('get', '/places/recent', 'Places used lately', z.array(placeSchema));
path('get', '/places/saved', 'Home and office', z.array(placeSchema));
path('post', '/places/reverse', 'The address of a point', placeSchema, { body: pointSchema });
path('post', '/routes', 'Ways between two places', z.array(routeSchema), {
  body: routeRequestSchema,
});
