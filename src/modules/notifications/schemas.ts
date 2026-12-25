import { z } from 'zod';
import { errorResponse, registry } from '../../http/openapi.ts';

export const NOTIFICATION_KINDS = [
  'request',
  'accepted',
  'declined',
  'cancelled',
  'match',
  'reminder',
  'started',
  'rate',
  'changed',
] as const;

export const notificationSchema = z
  .object({
    id: z.string(),
    kind: z.enum(NOTIFICATION_KINDS),
    rideId: z.string().optional().describe('The ride to open when the notification is tapped'),
    title: z.string(),
    message: z.string(),
    createdAt: z.iso.datetime(),
    read: z.boolean(),
  })
  .openapi('AppNotification');

const json = (schema: z.ZodType) => ({ content: { 'application/json': { schema } } });

registry.registerPath({
  method: 'get',
  path: '/notifications',
  tags: ['Notifications'],
  summary: 'Your notifications, newest first',
  security: [{ bearer: [] }],
  responses: {
    200: { description: 'OK', ...json(z.array(notificationSchema)) },
    default: errorResponse,
  },
});
registry.registerPath({
  method: 'post',
  path: '/notifications/read',
  tags: ['Notifications'],
  summary: 'Mark all as read',
  security: [{ bearer: [] }],
  responses: { 200: { description: 'OK', ...json(z.object({})) }, default: errorResponse },
});

export type AppNotification = z.infer<typeof notificationSchema>;
