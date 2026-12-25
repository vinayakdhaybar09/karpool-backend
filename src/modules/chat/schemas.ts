import { z } from 'zod';
import { errorResponse, registry } from '../../http/openapi.ts';
import { personSchema } from '../people/schemas.ts';

export const conversationSchema = z
  .object({
    id: z.string(),
    personId: z.string().describe('The co-rider the chat is with'),
    canSend: z
      .boolean()
      .describe(
        'true with a waiting request, or a shared ride that is upcoming or ended under 7 days ago',
      ),
    name: z.string(),
    company: z.string().optional(),
    role: z.string().optional(),
    photoUrl: z.string().optional(),
    gender: personSchema.shape.gender,
    workEmailVerified: z.boolean(),
    context: z.string().describe('Which ride it is about'),
    lastMessage: z.string(),
    lastAt: z.iso.datetime(),
    unread: z.number().int(),
  })
  .openapi('Conversation');

export const chatMessageSchema = z
  .object({
    id: z.string(),
    conversationId: z.string(),
    mine: z.boolean().describe('true when the signed-in user wrote it'),
    text: z.string().max(1000),
    createdAt: z.iso.datetime(),
  })
  .openapi('ChatMessage');

export const startBodySchema = z
  .object({ rideId: z.string().max(100), matchId: z.string().max(100) })
  .openapi('StartConversation');

export const sendBodySchema = z
  .object({
    text: z
      .string('Type a message first.')
      .trim()
      .min(1, 'Type a message first.')
      .max(1000, 'Messages can be up to 1000 characters.'),
    clientId: z
      .string()
      .min(1)
      .max(64)
      .optional()
      .describe('Chosen by the app. Sending the same one again returns the first message'),
  })
  .openapi('SendMessage');

export const pageQuerySchema = z.object({
  before: z.string().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

const json = (schema: z.ZodType) => ({ content: { 'application/json': { schema } } });
const tags = ['Chat'];
const security = [{ bearer: [] }];
const chatId = z.object({ id: z.string() });

registry.registerPath({
  method: 'get',
  path: '/conversations',
  tags,
  summary: 'Your chats, newest first, with the last message and unread count',
  security,
  responses: {
    200: { description: 'OK', ...json(z.array(conversationSchema)) },
    default: errorResponse,
  },
});
registry.registerPath({
  method: 'post',
  path: '/conversations',
  tags,
  summary: 'Start a chat with a match, or return the one that exists',
  security,
  request: { body: { required: true, ...json(startBodySchema) } },
  responses: { 200: { description: 'OK', ...json(conversationSchema) }, default: errorResponse },
});
registry.registerPath({
  method: 'get',
  path: '/conversations/{id}/messages',
  tags,
  summary: 'Messages in a chat, oldest first',
  security,
  request: { params: chatId, query: pageQuerySchema },
  responses: {
    200: { description: 'OK', ...json(z.array(chatMessageSchema)) },
    default: errorResponse,
  },
});
registry.registerPath({
  method: 'post',
  path: '/conversations/{id}/messages',
  tags,
  summary: 'Send a message',
  security,
  request: { params: chatId, body: { required: true, ...json(sendBodySchema) } },
  responses: { 200: { description: 'OK', ...json(chatMessageSchema) }, default: errorResponse },
});
registry.registerPath({
  method: 'post',
  path: '/conversations/{id}/read',
  tags,
  summary: 'Mark a chat as read',
  security,
  request: { params: chatId },
  responses: { 200: { description: 'OK', ...json(z.object({})) }, default: errorResponse },
});

export type Conversation = z.infer<typeof conversationSchema>;
