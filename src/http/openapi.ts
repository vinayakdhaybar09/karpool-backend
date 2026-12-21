import {
  extendZodWithOpenApi,
  OpenApiGeneratorV31,
  OpenAPIRegistry,
} from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';

extendZodWithOpenApi(z);

/** Every built operation registers here. It drives the document and what is "not built yet". */
export const registry = new OpenAPIRegistry();

registry.registerComponent('securitySchemes', 'bearer', { type: 'http', scheme: 'bearer' });

export const errorSchema = z.object({ status: z.number(), message: z.string() }).openapi('Error');

export const errorResponse = {
  description: 'Error. The app shows `message` to the user as it is.',
  content: { 'application/json': { schema: errorSchema } },
};

export function buildDocument() {
  return new OpenApiGeneratorV31(registry.definitions).generateDocument({
    openapi: '3.1.0',
    info: { title: 'Karpool API', version: '0.1.0' },
  });
}

export type ApiDocument = ReturnType<typeof buildDocument>;
