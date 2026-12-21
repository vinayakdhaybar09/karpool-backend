import { createHmac, timingSafeEqual } from 'node:crypto';
import { and, eq, gt, lt, sql } from 'drizzle-orm';
import type { Orm } from '../../db/client.ts';
import { verificationCodes } from '../../db/schema.ts';

export const CODE_MINUTES = 10;
export const CODE_ATTEMPTS = 5;

type Purpose = 'sms' | 'work_email';

/** One live code for each purpose and target: a new one replaces the old. */
export function createCodeStore(db: Orm, secret: string, now: () => Date) {
  // Four digits are quickly guessed from a plain hash, so the hash needs the secret.
  const hash = (purpose: Purpose, target: string, code: string) =>
    createHmac('sha256', secret).update(`${purpose}:${target}:${code}`).digest('hex');
  const matching = (purpose: Purpose, target: string) =>
    and(eq(verificationCodes.purpose, purpose), eq(verificationCodes.target, target));

  return {
    async save(purpose: Purpose, target: string, code: string): Promise<void> {
      const fresh = {
        codeHash: hash(purpose, target, code),
        attempts: 0,
        expiresAt: new Date(now().getTime() + CODE_MINUTES * 60_000),
        createdAt: now(),
      };
      await db
        .insert(verificationCodes)
        .values({ purpose, target, ...fresh })
        .onConflictDoUpdate({
          target: [verificationCodes.purpose, verificationCodes.target],
          set: fresh,
        });
    },

    /** True once for the right code. False for a wrong, expired, used or blocked one. */
    async use(purpose: Purpose, target: string, code: string): Promise<boolean> {
      // Counting first, in one statement, means parallel guesses cannot pass the limit.
      const [row] = await db
        .update(verificationCodes)
        .set({ attempts: sql`${verificationCodes.attempts} + 1` })
        .where(
          and(
            matching(purpose, target),
            lt(verificationCodes.attempts, CODE_ATTEMPTS),
            gt(verificationCodes.expiresAt, now()),
          ),
        )
        .returning({ id: verificationCodes.id, codeHash: verificationCodes.codeHash });
      if (!row) return false;
      const expected = Buffer.from(hash(purpose, target, code));
      if (!timingSafeEqual(Buffer.from(row.codeHash), expected)) return false;
      // Deleting decides the winner when the same right code arrives twice.
      const used = await db
        .delete(verificationCodes)
        .where(eq(verificationCodes.id, row.id))
        .returning({ id: verificationCodes.id });
      return used.length === 1;
    },

    async forget(purpose: Purpose, target: string): Promise<void> {
      await db.delete(verificationCodes).where(matching(purpose, target));
    },
  };
}

export type CodeStore = ReturnType<typeof createCodeStore>;
