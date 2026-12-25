import { z } from 'zod';
import { errorResponse, registry } from '../../http/openapi.ts';

export const ratingBodySchema = z
  .object({
    stars: z
      .number('Choose a rating from 1 to 5.')
      .int('Choose a rating from 1 to 5.')
      .min(1, 'Choose a rating from 1 to 5.')
      .max(5, 'Choose a rating from 1 to 5.')
      .nullable()
      .describe('null: we did not ride together'),
  })
  .openapi('Rating');

registry.registerPath({
  method: 'post',
  path: '/ride-requests/{id}/rating',
  tags: ['Ride day'],
  summary: 'Rate the other person on a ride you shared, or say you did not ride together',
  security: [{ bearer: [] }],
  request: {
    params: z.object({ id: z.string() }),
    body: { required: true, content: { 'application/json': { schema: ratingBodySchema } } },
  },
  responses: {
    200: { description: 'OK', content: { 'application/json': { schema: z.object({}) } } },
    default: errorResponse,
  },
});
