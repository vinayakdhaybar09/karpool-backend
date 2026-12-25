import { z } from 'zod';
import { errorResponse, registry } from '../../http/openapi.ts';

export const personSchema = z
  .object({
    id: z.string().describe('The same id as personId on a match'),
    name: z.string().describe('First name and last initial'),
    gender: z.enum(['female', 'male', 'non-binary', 'undisclosed']),
    company: z.string().optional(),
    role: z.string().optional(),
    rating: z.number().optional(),
    reviews: z.number().int(),
    tier: z.enum(['gold', 'platinum']).optional(),
    workEmailVerified: z.boolean(),
    completedRides: z.number().int(),
    photoUrl: z.string().optional(),
    skills: z.array(z.string()).optional(),
    interests: z.array(z.string()).optional(),
    joinedAt: z.iso.datetime().optional(),
  })
  .openapi('Person');

registry.registerPath({
  method: 'get',
  path: '/people/{id}',
  tags: ['Safety'],
  summary: "A co-rider's profile",
  security: [{ bearer: [] }],
  request: { params: z.object({ id: z.string() }) },
  responses: {
    200: { description: 'OK', content: { 'application/json': { schema: personSchema } } },
    default: errorResponse,
  },
});

export type Person = z.infer<typeof personSchema>;
