import { z } from 'zod';
import { errorResponse, registry } from '../../http/openapi.ts';
import { matchSchema } from '../matching/schemas.ts';

export const REQUEST_STATUSES = [
  'waiting',
  'accepted',
  'declined',
  'withdrawn',
  'cancelled',
  'expired',
] as const;

export const sendBodySchema = z
  .object({
    rideId: z.string().max(100).describe('Your ride'),
    matchId: z.string().max(100).describe("The other person's ride"),
  })
  .openapi('SendRequest');

export const sentSchema = z
  .object({ id: z.string(), status: z.enum(REQUEST_STATUSES) })
  .openapi('SentRequest');

export const rideRequestSchema = z
  .object({
    id: z.string(),
    rideId: z.string().describe('Your ride'),
    direction: z.enum(['sent', 'received']),
    status: z.enum(REQUEST_STATUSES),
    reason: z.enum(['ride_full', 'found_ride']).optional().describe('Set when Karpool closed it'),
    cancelledBy: z.enum(['you', 'them']).optional().describe('Who gave up an accepted seat'),
    createdAt: z.iso.datetime(),
    match: matchSchema,
  })
  .openapi('RideRequest');

export const ridePersonSchema = z
  .object({
    requestId: z.string(),
    match: matchSchema,
    phone: z
      .string()
      .optional()
      .describe('E.164. Only while the ride is upcoming, and only if they share it'),
    vehicle: z
      .object({
        model: z.string(),
        color: z.string(),
        plate: z.string(),
        state: z.string(),
        photoUrl: z.string().optional().describe('The car photo, shown only to an accepted rider'),
      })
      .optional()
      .describe("Only the driver's, and only to an accepted rider"),
    canRate: z.boolean().describe('True while you still owe them a rating'),
    myStars: z.number().int().min(1).max(5).nullable().optional(),
  })
  .openapi('RidePerson');

const json = (schema: z.ZodType) => ({ content: { 'application/json': { schema } } });
const empty = z.object({});

function path(
  method: 'get' | 'post',
  url: string,
  summary: string,
  reply: z.ZodType,
  request: { params?: z.ZodObject; body?: z.ZodType } = {},
) {
  registry.registerPath({
    method,
    path: url,
    tags: ['Matching'],
    summary,
    security: [{ bearer: [] }],
    request: {
      ...(request.params && { params: request.params }),
      ...(request.body && { body: { required: true, ...json(request.body) } }),
    },
    responses: { 200: { description: 'OK', ...json(reply) }, default: errorResponse },
  });
}

const byId = z.object({ id: z.string() });
const byRide = z.object({ rideId: z.string() });

path('post', '/ride-requests', 'Send a seat request (rider) or an offer (driver)', sentSchema, {
  body: sendBodySchema,
});
path('get', '/rides/{rideId}/requests', 'Requests on your ride', z.array(rideRequestSchema), {
  params: byRide,
});
path('post', '/ride-requests/{id}/accept', 'Accept a request or offer you received', empty, {
  params: byId,
});
path('post', '/ride-requests/{id}/decline', 'Decline a request or offer you received', empty, {
  params: byId,
});
path('post', '/ride-requests/{id}/withdraw', 'Take back a request you sent', empty, {
  params: byId,
});
path('post', '/ride-requests/{id}/cancel', 'Give up an accepted seat or remove a rider', empty, {
  params: byId,
});
path(
  'get',
  '/rides/{rideId}/people',
  'Co-riders with a confirmed seat',
  z.array(ridePersonSchema),
  {
    params: byRide,
  },
);

export type RideRequest = z.infer<typeof rideRequestSchema>;
export type RidePerson = z.infer<typeof ridePersonSchema>;
