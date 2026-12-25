import { and, asc, desc, eq, gt, lte } from 'drizzle-orm';
import type { Orm } from '../../db/client.ts';
import { entitlements, plans } from '../../db/schema.ts';
import { HttpError } from '../../http/errors.ts';

export const NEEDS_PRIME = 'Get Prime to post, request and accept rides.';
const WEEK = 7 * 24 * 3_600_000;

/** `onGranted` posts the person's daily rides as soon as they have Prime. */
export function createPrimeService(
  db: Orm,
  now: () => Date,
  onGranted?: (userId: string) => Promise<void>,
) {
  /** The Prime time that ends last and has not ended. */
  async function latest(userId: string) {
    const [row] = await db
      .select({
        planId: plans.id,
        name: plans.name,
        weeks: plans.weeks,
        endsAt: entitlements.endsAt,
      })
      .from(entitlements)
      .innerJoin(plans, eq(plans.id, entitlements.planId))
      .where(and(eq(entitlements.userId, userId), gt(entitlements.endsAt, now())))
      .orderBy(desc(entitlements.endsAt))
      .limit(1);
    return row;
  }

  /** Only Prime, however it was given. No trials, free rides or codes. */
  async function access(userId: string) {
    const [running] = await db
      .select({ id: entitlements.id })
      .from(entitlements)
      .where(
        and(
          eq(entitlements.userId, userId),
          lte(entitlements.startsAt, now()),
          gt(entitlements.endsAt, now()),
        ),
      )
      .limit(1);
    return running ? { allowed: true, note: '' } : { allowed: false, note: NEEDS_PRIME };
  }

  return {
    access,

    async requireAccess(userId: string): Promise<void> {
      if (!(await access(userId)).allowed) throw new HttpError(402, NEEDS_PRIME);
    },

    async subscription(userId: string) {
      const row = await latest(userId);
      return {
        access: await access(userId),
        subscription: row ? { ...row, endsAt: row.endsAt.toISOString() } : null,
      };
    },

    async plans() {
      const rows = await db.select().from(plans).orderBy(asc(plans.weeks));
      return rows.map(({ id, name, weeks, priceCents, discountCents }) => ({
        id,
        name,
        weeks,
        price: priceCents,
        discount: discountCents,
      }));
    },

    /** Adds a plan's weeks after whatever Prime time is left. */
    async grant(userId: string, planId: string, source: 'purchase' | 'referral' | 'support') {
      const [plan] = await db.select().from(plans).where(eq(plans.id, planId));
      if (!plan) throw new HttpError(404, 'That plan is not available.');
      const current = await latest(userId);
      const startsAt = current ? current.endsAt : now();
      const endsAt = new Date(startsAt.getTime() + plan.weeks * WEEK);
      await db.insert(entitlements).values({ userId, planId, startsAt, endsAt, source });
      await onGranted?.(userId);
      return endsAt;
    },
  };
}

export type PrimeService = ReturnType<typeof createPrimeService>;
