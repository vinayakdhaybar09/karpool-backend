import { and, eq, inArray, lt, or } from 'drizzle-orm';
import sharp from 'sharp';
import { afterCommit } from '../../db/after-commit.ts';
import type { Orm } from '../../db/client.ts';
import { uploads } from '../../db/schema.ts';
import { HttpError } from '../../http/errors.ts';
import type { RateLimiter } from '../../http/rate-limit.ts';
import type { FileStore } from '../../providers/files/index.ts';
import { keyOf, newKey, photoPath } from './keys.ts';

export const ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export const MAX_BYTES = 5 * 1024 * 1024;
/** The longest side after resizing, in pixels. A profile photo only ever shows as a small circle. */
const MAX_SIDE = { profile: 800, vehicle: 1600 } as const;
export type PhotoKind = keyof typeof MAX_SIDE;
/** A photo that was never saved is removed after this long. */
const KEEP_UNUSED_MS = 24 * 3_600_000;

const WRONG_TYPE = 'Choose a JPEG, PNG or WebP photo.';

export interface UploadDependencies {
  db: Orm;
  files: FileStore;
  limiter: Pick<RateLimiter, 'take'>;
  now: () => Date;
}

export function createUploadService({ db, files, limiter, now }: UploadDependencies) {
  /** Removes files after the surrounding transaction commits. A file that stays is cleaned up by the daily job. */
  const removeFiles = (keys: string[]) =>
    afterCommit(async () => {
      await Promise.all(keys.map((key) => files.remove(key).catch(() => undefined)));
    });

  return {
    /** Gives out an address to send one photo to, and the permanent address to save afterwards. */
    async create(
      userId: string,
      input: { contentType: string; sizeBytes: number; kind?: PhotoKind },
      origin: string,
    ) {
      const type = input.contentType.toLowerCase();
      if (!(ALLOWED_TYPES as readonly string[]).includes(type))
        throw new HttpError(400, WRONG_TYPE);
      if (input.sizeBytes > MAX_BYTES) throw new HttpError(400, 'Choose a photo under 5 MB.');
      await limiter.take(`upload:${userId}`, { max: 30, windowMs: 3_600_000 });
      const key = newKey();
      await db.insert(uploads).values({
        userId,
        key,
        contentType: type,
        kind: input.kind ?? 'vehicle',
        createdAt: now(),
      });
      return { uploadUrl: files.uploadUrl(key, origin), url: photoPath(key)! };
    },

    /**
     * The file arrived. It is read as an image whatever the phone said it was, turned upright,
     * made smaller and re-saved as a plain JPEG. That drops every kind of metadata, location included.
     */
    async receive(key: string, bytes: Buffer): Promise<void> {
      const [row] = await db.select().from(uploads).where(eq(uploads.key, key));
      if (!row) throw new HttpError(404, 'This photo address is not valid. Try again.');
      if (row.status !== 'pending') {
        throw new HttpError(409, 'This photo was already sent. Choose it again.');
      }
      if (bytes.length > MAX_BYTES) throw new HttpError(400, 'Choose a photo under 5 MB.');
      let clean: Buffer;
      try {
        const image = sharp(bytes, { limitInputPixels: 50_000_000, failOn: 'error' });
        const { format } = await image.metadata();
        if (format !== 'jpeg' && format !== 'png' && format !== 'webp') {
          throw new HttpError(400, WRONG_TYPE);
        }
        clean = await image
          .rotate()
          .resize({
            width: MAX_SIDE[row.kind],
            height: MAX_SIDE[row.kind],
            fit: 'inside',
            withoutEnlargement: true,
          })
          .flatten({ background: '#ffffff' })
          .jpeg({ quality: 82 })
          .toBuffer();
      } catch (error) {
        if (error instanceof HttpError) throw error;
        throw new HttpError(400, 'That file could not be read as a photo. Choose another.');
      }
      await files.put(key, clean);
      const marked = await db
        .update(uploads)
        .set({ status: 'ready' })
        .where(and(eq(uploads.key, key), eq(uploads.status, 'pending')))
        .returning({ id: uploads.id });
      if (!marked.length) {
        await files.remove(key);
        throw new HttpError(409, 'This photo was already sent. Choose it again.');
      }
    },

    /**
     * A profile or vehicle is saving this address. Returns the key to keep (null: no photo).
     * Inside the saving transaction, so a failed save leaves the upload free to try again.
     * The address must be one of this person's own, sent and cleaned, and not used before.
     */
    async claim(
      tx: Orm,
      userId: string,
      url: string,
      current: string | null,
      kind: PhotoKind,
    ): Promise<string | null> {
      if (url === '') return null;
      const key = keyOf(url);
      if (!key) throw new HttpError(400, 'That photo is not valid. Choose it again.');
      if (key === current) return current;
      const [row] = await tx.select().from(uploads).where(eq(uploads.key, key)).for('update');
      if (!row || row.userId !== userId || row.status !== 'ready' || row.kind !== kind) {
        throw new HttpError(400, 'That photo is not available. Choose it again.');
      }
      await tx.update(uploads).set({ status: 'used' }).where(eq(uploads.id, row.id));
      return key;
    },

    /** The photo is no longer on a profile or vehicle: its record and file go. */
    async release(tx: Orm, userId: string, keys: (string | null | undefined)[]): Promise<void> {
      const gone = keys.filter((k): k is string => !!k);
      if (!gone.length) return;
      const rows = await tx
        .delete(uploads)
        .where(and(eq(uploads.userId, userId), inArray(uploads.key, gone)))
        .returning({ key: uploads.key });
      removeFiles(rows.map((r) => r.key));
    },

    /** Closing an account removes every photo the person ever sent. */
    async removeAll(tx: Orm, userId: string): Promise<void> {
      const rows = await tx
        .delete(uploads)
        .where(eq(uploads.userId, userId))
        .returning({ key: uploads.key });
      removeFiles(rows.map((r) => r.key));
    },

    /** The short-lived address of a photo, for the redirect behind `/photos/<name>`. */
    async readUrl(key: string, origin: string): Promise<string> {
      const [row] = await db
        .select({ status: uploads.status })
        .from(uploads)
        .where(eq(uploads.key, key));
      // A photo not yet saved on a profile can still be shown to the person choosing it.
      if (!row || row.status === 'pending') throw new HttpError(404, 'This photo is gone.');
      return files.readUrl(key, origin);
    },

    /** Daily: removes photos that were sent but never saved. Returns how many. */
    async removeUnused(): Promise<number> {
      const before = new Date(now().getTime() - KEEP_UNUSED_MS);
      const rows = await db
        .delete(uploads)
        .where(
          and(
            lt(uploads.createdAt, before),
            or(eq(uploads.status, 'pending'), eq(uploads.status, 'ready')),
          ),
        )
        .returning({ key: uploads.key });
      await Promise.all(rows.map((r) => files.remove(r.key).catch(() => undefined)));
      return rows.length;
    },
  };
}

export type UploadService = ReturnType<typeof createUploadService>;
