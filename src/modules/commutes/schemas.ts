import { z } from 'zod';
import { errorResponse, registry } from '../../http/openapi.ts';

export const placeSchema = z
  .object({
    id: z.string().max(300),
    name: z.string().max(200),
    address: z.string().max(300),
    latitude: z.number().min(-90).max(90),
    longitude: z.number().min(-180).max(180),
    kind: z.enum(['home', 'office']).optional(),
  })
  .openapi('Place');

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Choose a time.');

const isTimeZone = (zone: string) => {
  // Offsets such as "+05:30" are accepted by Intl but do not follow daylight saving.
  if (!/^[A-Za-z]/.test(zone)) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
};

export const commuteSchema = z
  .object({
    home: placeSchema,
    office: placeSchema,
    leaveHome: time,
    leaveOffice: time,
    days: z
      .array(z.enum(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']))
      .min(1, 'Choose at least one day.')
      .max(7),
    seats: z.number().int().min(1).max(4).optional(),
    pricePerSeat: z.number().int().min(0).max(1_000_000).nullable().optional(),
    morningOn: z.boolean().optional(),
    eveningOn: z.boolean().optional(),
    timeZone: z.string().max(64).refine(isTimeZone, 'Check the time zone on your phone.'),
  })
  .openapi('Commute');

export type Commute = z.infer<typeof commuteSchema>;

registry.registerPath({
  method: 'post',
  path: '/commutes',
  tags: ['Commute'],
  summary: 'Save the daily commute',
  security: [{ bearer: [] }],
  request: { body: { required: true, content: { 'application/json': { schema: commuteSchema } } } },
  responses: {
    200: { description: 'OK', content: { 'application/json': { schema: commuteSchema } } },
    default: errorResponse,
  },
});
