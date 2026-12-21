import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import { and, eq, gt, lt, sql } from 'drizzle-orm';
import type { Logger } from 'pino';
import type { Config } from '../../config.ts';
import type { Orm } from '../../db/client.ts';
import { verificationCodes } from '../../db/schema.ts';
import type { SmsVerifier } from './index.ts';

export const CODE_MINUTES = 10;
export const CODE_ATTEMPTS = 5;

export interface LocalSmsOptions {
  db: Orm;
  logger: Logger;
  now: () => Date;
  config: Pick<Config, 'NODE_ENV' | 'JWT_SECRET' | 'DEV_OTP_CODE'>;
}

/** No SMS is sent: the code is printed in the server log. */
export function createLocalSmsVerifier({ db, logger, now, config }: LocalSmsOptions): SmsVerifier {
  if (config.NODE_ENV === 'production') {
    throw new Error('The local SMS provider is not allowed in production.');
  }
  // Four digits are quickly guessed from a plain hash, so the hash needs the secret.
  const hash = (phone: string, code: string) =>
    createHmac('sha256', config.JWT_SECRET).update(`sms:${phone}:${code}`).digest('hex');
  const target = (phone: string) =>
    and(eq(verificationCodes.purpose, 'sms'), eq(verificationCodes.target, phone));

  return {
    async send(phone) {
      const code = config.DEV_OTP_CODE ?? String(randomInt(10_000)).padStart(4, '0');
      const fresh = {
        codeHash: hash(phone, code),
        attempts: 0,
        expiresAt: new Date(now().getTime() + CODE_MINUTES * 60_000),
        createdAt: now(),
      };
      await db
        .insert(verificationCodes)
        .values({ purpose: 'sms', target: phone, ...fresh })
        .onConflictDoUpdate({
          target: [verificationCodes.purpose, verificationCodes.target],
          set: fresh,
        });
      if (config.NODE_ENV === 'development') {
        logger.info(`Sign-in code for the number ending ${phone.slice(-4)}: ${code}`);
      }
    },

    async check(phone, code) {
      // Counting first, in one statement, means parallel guesses cannot pass the limit.
      const [row] = await db
        .update(verificationCodes)
        .set({ attempts: sql`${verificationCodes.attempts} + 1` })
        .where(
          and(
            target(phone),
            lt(verificationCodes.attempts, CODE_ATTEMPTS),
            gt(verificationCodes.expiresAt, now()),
          ),
        )
        .returning({ id: verificationCodes.id, codeHash: verificationCodes.codeHash });
      if (!row) return false;
      if (!timingSafeEqual(Buffer.from(row.codeHash), Buffer.from(hash(phone, code)))) return false;
      // Deleting decides the winner when the same right code arrives twice.
      const used = await db
        .delete(verificationCodes)
        .where(eq(verificationCodes.id, row.id))
        .returning({ id: verificationCodes.id });
      return used.length === 1;
    },
  };
}
