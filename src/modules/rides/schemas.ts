import { z } from 'zod';
import { errorResponse, registry } from '../../http/openapi.ts';
import { placeSchema } from '../commutes/schemas.ts';
import { pointSchema } from '../places/schemas.ts';

const kind = z.enum(['offer', 'request']);
const poolType = z.enum(['car', 'bike']);
const route = z.array(pointSchema).max(20_000);

export const newRideSchema = z
  .object({
    kind,
    poolType,
    from: placeSchema,
    to: placeSchema,
    /** Sent by the app, but the server uses its own values from the route token. */
    via: z.string().max(200).optional(),
    route,
    routeToken: z.uuid('Choose the route again.').optional(),
    viaPoints: z.array(placeSchema).max(5).optional(),
    departAt: z.iso.datetime({ offset: true, error: 'Choose a time.' }),
    seats: z.number().int().min(1).max(4),
    pricePerSeat: z.number().int().min(0).optional(),
  })
  .openapi('NewRide');

export const ridePatchSchema = newRideSchema.partial().openapi('RidePatch');
export const rideQuerySchema = z.object({
  status: z.enum(['upcoming', 'completed', 'expired']),
});

export const rideSchema = z
  .object({
    id: z.string(),
    kind,
    status: z.enum(['upcoming', 'completed', 'expired']),
    poolType,
    from: placeSchema,
    to: placeSchema,
    via: z.string().optional(),
    viaPoints: z.array(placeSchema).optional(),
    route,
    distanceM: z.number().int(),
    departAt: z.iso.datetime(),
    seats: z.number().int(),
    seatsLeft: z.number().int(),
    startedAt: z.iso.datetime().optional(),
    endedAt: z.iso.datetime().optional(),
    pricePerSeat: z.number().int().optional(),
  })
  .openapi('Ride');

export type NewRide = z.infer<typeof newRideSchema>;
export type RidePatch = z.infer<typeof ridePatchSchema>;
export type RideResponse = z.infer<typeof rideSchema>;

const json = (schema: z.ZodType) => ({ content: { 'application/json': { schema } } });
const byId = z.object({ id: z.string() });

function path(
  method: 'get' | 'post' | 'patch' | 'delete',
  url: string,
  summary: string,
  reply: z.ZodType,
  request: { params?: z.ZodObject; query?: z.ZodObject; body?: z.ZodType } = {},
) {
  registry.registerPath({
    method,
    path: url,
    tags: ['Rides'],
    summary,
    security: [{ bearer: [] }],
    request: {
      ...(request.params && { params: request.params }),
      ...(request.query && { query: request.query }),
      ...(request.body && { body: { required: true, ...json(request.body) } }),
    },
    responses: { 200: { description: 'OK', ...json(reply) }, default: errorResponse },
  });
}

path('get', '/rides', 'Your rides by status', z.array(rideSchema), { query: rideQuerySchema });
path('post', '/rides', 'Post a ride', rideSchema, { body: newRideSchema });
path('patch', '/rides/{id}', 'Change a ride', rideSchema, { params: byId, body: ridePatchSchema });
path('delete', '/rides/{id}', 'Cancel a ride', z.object({}), { params: byId });
path('get', '/rides/{id}/affected', 'People with a request', z.object({ people: z.number() }), {
  params: byId,
});
