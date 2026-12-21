import { z } from 'zod';
import { errorResponse, registry } from '../../http/openapi.ts';
import { domainOf, PERSONAL_DOMAINS } from './domains.ts';

const email = z
  .string('Enter a valid email address.')
  .trim()
  .toLowerCase()
  .max(254, 'Enter a valid email address.')
  .pipe(
    z
      .email('Enter a valid email address.')
      .refine(
        (value) => !PERSONAL_DOMAINS.has(domainOf(value)),
        'Use your work email, not a personal one.',
      ),
  );

export const sendEmailCodeSchema = z.object({ email, companyId: z.string().max(64).optional() });
export const verifyEmailSchema = z.object({
  email,
  code: z.string('Enter the 4-digit code').regex(/^\d{4}$/, 'Enter the 4-digit code'),
});
export const companyQuerySchema = z.object({ q: z.string().max(80).optional() });

const company = z.object({ id: z.string(), name: z.string() }).openapi('Company');
const json = (schema: z.ZodType) => ({ content: { 'application/json': { schema } } });
const secured = [{ bearer: [] }];

registry.registerPath({
  method: 'get',
  path: '/companies',
  tags: ['Work email'],
  summary: 'Companies by part of the name',
  security: secured,
  request: { query: companyQuerySchema },
  responses: { 200: { description: 'OK', ...json(z.array(company)) }, default: errorResponse },
});

function post(path: string, summary: string, body: z.ZodType, reply: z.ZodType) {
  registry.registerPath({
    method: 'post',
    path,
    tags: ['Work email'],
    summary,
    security: secured,
    request: { body: { required: true, ...json(body) } },
    responses: { 200: { description: 'OK', ...json(reply) }, default: errorResponse },
  });
}

post(
  '/work-email/send-code',
  'Email a 4-digit code',
  sendEmailCodeSchema,
  z.object({ resendInSeconds: z.number() }),
);
post(
  '/work-email/verify',
  'Check the code and record the company',
  verifyEmailSchema,
  z.object({ verified: z.boolean(), companyName: z.string() }),
);
