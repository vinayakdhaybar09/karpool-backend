import { z } from 'zod';
import { errorResponse, registry } from '../../http/openapi.ts';

const phone = z
  .string('Enter a valid US mobile number')
  .regex(/^\+1[2-9]\d{2}[2-9]\d{6}$/, 'Enter a valid US mobile number');
const code = z.string('Enter the 4-digit code').regex(/^\d{4}$/, 'Enter the 4-digit code');

export const sendCodeSchema = z.object({ phone });
export const verifyCodeSchema = z.object({ phone, code });
export const refreshSchema = z.object({
  refreshToken: z.string('Please sign in again.').min(1).max(200),
});

const resendSchema = z.object({ resendInSeconds: z.number() });
const tokensSchema = z.object({ token: z.string(), refreshToken: z.string() }).openapi('Tokens');

const json = (schema: z.ZodType) => ({ content: { 'application/json': { schema } } });
const ok = (schema: z.ZodType) => ({ description: 'OK', ...json(schema) });

function post(path: string, summary: string, body: z.ZodType | undefined, reply: z.ZodType) {
  registry.registerPath({
    method: 'post',
    path,
    tags: ['Auth'],
    summary,
    ...(path === '/auth/sign-out' ? { security: [{ bearer: [] }] } : {}),
    ...(body ? { request: { body: { required: true, ...json(body) } } } : {}),
    responses: { 200: ok(reply), default: errorResponse },
  });
}

post('/auth/otp/send', 'Send a 4-digit code', sendCodeSchema, resendSchema);
post('/auth/otp/verify', 'Check the code and sign in', verifyCodeSchema, tokensSchema);
post('/auth/refresh', 'Exchange a refresh token for a new pair', refreshSchema, tokensSchema);
post('/auth/sign-out', 'End this session', undefined, z.object({}));
