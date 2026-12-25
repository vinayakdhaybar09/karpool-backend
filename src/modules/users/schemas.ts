import { z } from 'zod';
import { errorResponse, registry } from '../../http/openapi.ts';
import { commuteSchema } from '../commutes/schemas.ts';
import { detailsPatchSchema, detailsSchema } from './details.ts';

const gender = z.enum(['female', 'male', 'non-binary', 'undisclosed']);
const role = z.enum(['driver', 'rider']);
const name = (label: string) =>
  z.string().trim().min(1, `Enter your ${label}.`).max(50, `That ${label} is too long.`);

export const profileUpdateSchema = z
  .object({
    firstName: name('first name'),
    lastName: name('last name'),
    gender,
    /** Accepted and ignored until referrals arrive in Phase 8. */
    inviteCode: z.string().max(40),
    photoUrl: z.string().max(2000),
    commuteRole: role,
    companyId: z.string().max(64).nullable(),
    companyName: z.string().trim().max(80).nullable(),
  })
  .partial()
  .openapi('ProfileUpdate');

export type ProfileUpdate = z.infer<typeof profileUpdateSchema>;

/** The owner's own profile. Other people never get this shape. */
export const userSchema = z
  .object({
    id: z.string(),
    firstName: z.string(),
    lastName: z.string(),
    phone: z.string(),
    photoUrl: z.string().optional().describe('A path on this server: /photos/<name>'),
    workEmailVerified: z.boolean(),
    gender: gender.optional(),
    commuteRole: role.optional(),
    companyId: z.string().nullable().optional(),
    companyName: z.string().nullable().optional(),
    joinedAt: z.iso.datetime().optional(),
    rating: z.number().optional().describe('Only from the third rating, as riders see it'),
    reviews: z.number().int().optional(),
    completedRides: z.number().int().optional(),
    commute: commuteSchema.optional(),
    details: detailsSchema.partial().optional(),
  })
  .openapi('User');

export type UserResponse = z.infer<typeof userSchema>;

const json = (schema: z.ZodType) => ({ content: { 'application/json': { schema } } });

function path(
  method: 'get' | 'patch' | 'delete',
  url: string,
  summary: string,
  reply: z.ZodType,
  body?: z.ZodType,
) {
  registry.registerPath({
    method,
    path: url,
    tags: ['Profile'],
    summary,
    security: [{ bearer: [] }],
    ...(body ? { request: { body: { required: true, ...json(body) } } } : {}),
    responses: { 200: { description: 'OK', ...json(reply) }, default: errorResponse },
  });
}

path('get', '/users/me', 'The signed-in user', userSchema);
path('patch', '/users/me', 'Change the profile', userSchema, profileUpdateSchema);
path('delete', '/users/me', 'Delete the account', z.object({}));
path('patch', '/users/me/details', 'Change only the fields sent', z.object({}), detailsPatchSchema);
