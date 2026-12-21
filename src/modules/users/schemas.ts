import { z } from 'zod';
import { errorResponse, registry } from '../../http/openapi.ts';

/** Commute, vehicle and photo fields are added in later phases. */
export const userSchema = z
  .object({
    id: z.string(),
    firstName: z.string(),
    lastName: z.string(),
    phone: z.string(),
    workEmailVerified: z.boolean(),
    gender: z.enum(['female', 'male', 'non-binary', 'undisclosed']).optional(),
    commuteRole: z.enum(['driver', 'rider']).optional(),
    joinedAt: z.iso.datetime().optional(),
  })
  .openapi('User');

export type UserResponse = z.infer<typeof userSchema>;

registry.registerPath({
  method: 'get',
  path: '/users/me',
  tags: ['Profile'],
  summary: 'The signed-in user',
  security: [{ bearer: [] }],
  responses: {
    200: { description: 'OK', content: { 'application/json': { schema: userSchema } } },
    default: errorResponse,
  },
});
