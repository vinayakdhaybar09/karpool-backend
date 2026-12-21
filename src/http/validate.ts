import type { z } from 'zod';
import { HttpError } from './errors.ts';

/** Checks input. The first problem is shown to the person, so schemas carry plain messages. */
export function parse<T extends z.ZodType>(schema: T, input: unknown): z.output<T> {
  const result = schema.safeParse(input ?? {});
  if (result.success) return result.data;
  throw new HttpError(400, result.error.issues[0]?.message ?? 'The request was not valid.');
}
