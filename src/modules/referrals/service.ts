import { randomInt } from 'node:crypto';
import { and, count, desc, eq, isNotNull, sql } from 'drizzle-orm';
import type { Orm } from '../../db/client.ts';
import { referralCodes, referralRewards, referrals } from '../../db/schema.ts';
import type { RateLimiter } from '../../http/rate-limit.ts';
import type { PrimeService } from '../prime/service.ts';

/** Friends who joined Prime with your code, and the free weeks that earns. */
export const MILESTONES = [
  { friends: 1, weeks: 1 },
  { friends: 3, weeks: 4 },
  { friends: 5, weeks: 26 },
  { friends: 10, weeks: 52 },
];

// No 0, O, 1 or I: codes are read aloud and typed.
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const newCode = () =>
  `KARP${Array.from({ length: 4 }, () => LETTERS[randomInt(LETTERS.length)]).join('')}`;

const isUniqueViolation = (error: unknown) =>
  [
    (error as { code?: string })?.code,
    (error as { cause?: { code?: string } })?.cause?.code,
  ].includes('23505');

export interface ReferralOptions {
  db: Orm;
  prime: PrimeService;
  limiter: RateLimiter;
  /** Asked, not looked up: purchases belong to the payments module. */
  hasPurchased: (userId: string) => Promise<boolean>;
}

export function createReferralService({ db, prime, limiter, hasPurchased }: ReferralOptions) {
  async function codeFor(userId: string): Promise<string> {
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const [existing] = await db
        .select({ code: referralCodes.code })
        .from(referralCodes)
        .where(eq(referralCodes.userId, userId));
      if (existing) return existing.code;
      try {
        await db.insert(referralCodes).values({ userId, code: newCode() }).onConflictDoNothing({
          target: referralCodes.userId,
        });
      } catch (error) {
        // Someone else has that code: draw another.
        if (!isUniqueViolation(error)) throw error;
      }
    }
    throw new Error('Could not make a referral code.');
  }

  return {
    async me(userId: string) {
      const [{ joined } = { joined: 0 }] = await db
        .select({ joined: count() })
        .from(referrals)
        .where(and(eq(referrals.referrerId, userId), isNotNull(referrals.qualifiedAt)));
      return { code: await codeFor(userId), joined, milestones: MILESTONES };
    },

    /**
     * Uses a friend's code. False for an unknown code, your own, or when you already used a
     * different one. The same code again is still true, so a retry never looks like a failure.
     */
    async redeem(userId: string, raw: string): Promise<boolean> {
      await limiter.take(`redeem:${userId}`, { max: 20, windowMs: 3_600_000 });
      const code = raw.trim().toUpperCase();
      const [owner] = await db
        .select({ userId: referralCodes.userId })
        .from(referralCodes)
        .where(eq(referralCodes.code, code));
      if (!owner || owner.userId === userId) return false;

      const [mine] = await db
        .select({ referrerId: referrals.referrerId })
        .from(referrals)
        .where(eq(referrals.referredId, userId));
      if (mine) return mine.referrerId === owner.userId;

      // Only for people who have not bought yet: the reward is for bringing a new buyer.
      if (await hasPurchased(userId)) return false;
      // Two people using each other's codes would reward each other.
      const [loop] = await db
        .select({ id: referrals.referredId })
        .from(referrals)
        .where(and(eq(referrals.referredId, owner.userId), eq(referrals.referrerId, userId)));
      if (loop) return false;

      await db
        .insert(referrals)
        .values({ referredId: userId, referrerId: owner.userId })
        .onConflictDoNothing();
      return true;
    },

    /**
     * Called inside the payment's transaction, on a person's first purchase. Counts the friend
     * for whoever referred them and gives each milestone reached, once.
     */
    async firstPurchase(tx: Orm, userId: string): Promise<void> {
      const [link] = await tx
        .select()
        .from(referrals)
        .where(eq(referrals.referredId, userId))
        .for('update');
      if (!link || link.qualifiedAt) return;
      // Friends of one person paying at the same time must be counted one after another.
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext(${`referral:${link.referrerId}`}))`,
      );
      await tx
        .update(referrals)
        .set({ qualifiedAt: sql`now()` })
        .where(eq(referrals.referredId, userId));
      const [{ joined } = { joined: 0 }] = await tx
        .select({ joined: count() })
        .from(referrals)
        .where(and(eq(referrals.referrerId, link.referrerId), isNotNull(referrals.qualifiedAt)));
      for (const { friends, weeks } of MILESTONES) {
        if (joined < friends) continue;
        const [reward] = await tx
          .insert(referralRewards)
          .values({ userId: link.referrerId, friends, weeks })
          .onConflictDoNothing()
          .returning({ id: referralRewards.id });
        if (reward) await prime.grantWeeks(link.referrerId, weeks, 'referral', tx);
      }
    },

    /** Free weeks earned, newest first. */
    async rewards(userId: string) {
      return db
        .select({
          id: referralRewards.id,
          weeks: referralRewards.weeks,
          at: referralRewards.createdAt,
        })
        .from(referralRewards)
        .where(eq(referralRewards.userId, userId))
        .orderBy(desc(referralRewards.createdAt))
        .limit(100);
    },
  };
}

export type ReferralService = ReturnType<typeof createReferralService>;
