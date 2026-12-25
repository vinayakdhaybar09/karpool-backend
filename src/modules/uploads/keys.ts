import { randomBytes } from 'node:crypto';

/** The name of a stored photo: random, so it cannot be guessed, and always a JPEG. */
export const SAFE_KEY = /^[A-Za-z0-9_-]{32}\.jpg$/;

export const newKey = () => `${randomBytes(24).toString('base64url')}.jpg`;

/** What the app stores and shows. A path on this server, so it survives a change of address. */
export const photoPath = (key: string | null | undefined): string | undefined =>
  key ? `/photos/${key}` : undefined;

/** The key inside a saved photo address, or undefined when it is not one of ours. */
export function keyOf(url: string): string | undefined {
  const match = /\/photos\/([A-Za-z0-9_-]{32}\.jpg)$/.exec(url.split(/[?#]/)[0] ?? '');
  return match?.[1];
}
