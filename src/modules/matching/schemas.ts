import { z } from 'zod';
import { errorResponse, registry } from '../../http/openapi.ts';
import { pointSchema } from '../places/schemas.ts';

const stopSchema = z.object({
  name: z.string(),
  latitude: z.number(),
  longitude: z.number(),
  distanceM: z.number().describe('Straight-line distance in meters from your own start or end'),
  alongM: z.number().describe("Meters along the driver's route, to order the stops"),
  at: z.iso.datetime().describe('Estimated time the driver gets there'),
});

// Not the registered Point: extending that one makes the document say "allOf", not an object.
const tripPointSchema = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  name: z.string().describe('Empty while only an area is sent'),
  area: z.boolean().optional().describe('true: only roughly here'),
});

export const matchSchema = z
  .object({
    id: z.string().describe("The co-rider's ride"),
    personId: z.string().describe('The co-rider: used for profile, block and report'),
    name: z.string().describe('First name and last initial'),
    company: z.string().optional(),
    role: z.string().optional(),
    photoUrl: z.string().optional().describe('Their profile photo: a path on this server'),
    rating: z.number().optional(),
    reviews: z.number().int(),
    tier: z.enum(['gold', 'platinum']).optional(),
    workEmailVerified: z.boolean(),
    lastActiveMins: z.number().int(),
    completedRides: z.number().int(),
    departAt: z.iso.datetime(),
    pricePerSeat: z.number().int().describe("US cents. The driver's price"),
    seats: z.number().int(),
    from: tripPointSchema.optional().describe("The driver's open start. Never a rider's"),
    to: tripPointSchema.optional().describe("The driver's open end. Never a rider's"),
    route: z.array(pointSchema).optional().describe("The driver's open line, never a rider's"),
    pickup: stopSchema,
    drop: stopSchema,
  })
  .openapi('Match');

export const poolCountsSchema = z
  .object({ car: z.number().int(), bike: z.number().int() })
  .openapi('PoolCounts');

export const matchQuerySchema = z.object({ poolType: z.enum(['car', 'bike']).default('car') });

const json = (schema: z.ZodType) => ({ content: { 'application/json': { schema } } });

registry.registerPath({
  method: 'get',
  path: '/rides/{rideId}/matches',
  tags: ['Matching'],
  summary: 'People going your way',
  security: [{ bearer: [] }],
  request: { params: z.object({ rideId: z.string() }), query: matchQuerySchema },
  responses: { 200: { description: 'OK', ...json(z.array(matchSchema)) }, default: errorResponse },
});
registry.registerPath({
  method: 'get',
  path: '/rides/{rideId}/matches/pools',
  tags: ['Matching'],
  summary: 'How many matches each pool type has',
  security: [{ bearer: [] }],
  request: { params: z.object({ rideId: z.string() }) },
  responses: { 200: { description: 'OK', ...json(poolCountsSchema) }, default: errorResponse },
});

export type Match = z.infer<typeof matchSchema>;
