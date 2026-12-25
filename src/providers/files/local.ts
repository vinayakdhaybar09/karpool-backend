import { createHmac, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Router } from 'express';
import express from 'express';
import type { Config } from '../../config.ts';
import { HttpError } from '../../http/errors.ts';
import { SAFE_KEY } from '../../modules/uploads/keys.ts';
import type { FileStore } from './index.ts';

const UPLOAD_MINUTES = 15;
const READ_MINUTES = 5;
export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

type LocalConfig = Pick<Config, 'NODE_ENV' | 'JWT_SECRET' | 'STORAGE_DIR'>;

/** Photos on this computer's disk, with addresses signed like S3's. For development and tests only. */
export function createLocalFiles(
  config: LocalConfig,
  now: () => Date = () => new Date(),
): FileStore & {
  root: string;
  verify(purpose: 'put' | 'get', key: string, query: unknown): boolean;
  read(key: string): Promise<Buffer | undefined>;
} {
  if (config.NODE_ENV === 'production') {
    throw new Error('The local file store is not allowed in production.');
  }
  const root = path.resolve(config.STORAGE_DIR);
  const file = (key: string) => {
    // Keys are made by this server, but a path is never built from anything unchecked.
    if (!SAFE_KEY.test(key)) throw new Error('Bad file name.');
    return path.join(root, key);
  };
  const sign = (purpose: string, key: string, expires: number) =>
    createHmac('sha256', config.JWT_SECRET)
      .update(`${purpose}:${key}:${expires}`)
      .digest('base64url');
  const signed = (purpose: 'put' | 'get', key: string, minutes: number) => {
    const expires = Math.floor(now().getTime() / 1000) + minutes * 60;
    return `exp=${expires}&sig=${sign(purpose, key, expires)}`;
  };
  return {
    name: 'local',
    root,
    uploadUrl: (key, origin) => `${origin}/uploads/${key}?${signed('put', key, UPLOAD_MINUTES)}`,
    readUrl: (key, origin) => `${origin}/files/${key}?${signed('get', key, READ_MINUTES)}`,
    async put(key, bytes) {
      await mkdir(root, { recursive: true });
      await writeFile(file(key), bytes);
    },
    async remove(key) {
      await rm(file(key), { force: true });
    },
    async read(key) {
      try {
        return await readFile(file(key));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
        throw error;
      }
    },
    verify(purpose, key, query) {
      const { exp, sig } = (query ?? {}) as Record<string, unknown>;
      if (typeof exp !== 'string' || typeof sig !== 'string') return false;
      const expires = Number(exp);
      if (!Number.isInteger(expires) || expires * 1000 < now().getTime()) return false;
      const wanted = Buffer.from(sign(purpose, key, expires));
      const given = Buffer.from(sig);
      return wanted.length === given.length && timingSafeEqual(wanted, given);
    },
  };
}

export type LocalFiles = ReturnType<typeof createLocalFiles>;

/**
 * The two addresses S3 would serve itself: where a file is sent, and where it is read.
 * Both need a signature that this server made, so a guessed address does nothing.
 */
export function localFileRoutes(
  files: LocalFiles,
  receive: (key: string, bytes: Buffer) => Promise<void>,
): Router {
  const router = Router();
  const invalid = () => new HttpError(403, 'This address has expired. Try again.');
  router.put(
    '/uploads/:key',
    // The address is checked before any of the file is read.
    (req, _res, next) => {
      const key = String(req.params.key);
      if (!SAFE_KEY.test(key) || !files.verify('put', key, req.query)) throw invalid();
      next();
    },
    // Whatever the phone calls the file, it is read as bytes. Too large is refused here.
    express.raw({ type: () => true, limit: MAX_UPLOAD_BYTES }),
    async (req, res) => {
      const key = String(req.params.key);
      const bytes = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (!bytes.length) throw new HttpError(400, 'The photo was empty. Choose it again.');
      try {
        await receive(key, bytes);
      } catch (error) {
        // Says what arrived, never the picture: enough to tell a wrong file from a broken one.
        req.log.warn(
          {
            bytes: bytes.length,
            contentType: req.headers['content-type'],
            firstBytes: bytes.subarray(0, 8).toString('hex'),
            reason: (error as Error).message,
          },
          'A photo was refused',
        );
        throw error;
      }
      res.status(200).json({});
    },
  );
  router.get('/files/:key', async (req, res) => {
    const key = String(req.params.key);
    if (!SAFE_KEY.test(key) || !files.verify('get', key, req.query)) throw invalid();
    const bytes = await files.read(key);
    if (!bytes) throw new HttpError(404, 'This photo is gone.');
    res.type('image/jpeg').set('Cache-Control', 'private, max-age=300').send(bytes);
  });
  return router;
}
