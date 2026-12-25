import { and, asc, desc, eq, gt, lte, sql } from 'drizzle-orm';
import type { Orm } from '../../db/client.ts';
import { afterCommit } from '../../db/after-commit.ts';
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
  async function latest(userId: string, q: Orm = db) {
    const [row] = await q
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

  async function extend(
    userId: string,
    plan: { id: string; weeks: number },
    source: 'purchase' | 'referral' | 'support',
    q: Orm,
  ) {
    // Two grants for one person at once must queue up, or both would start at the same time.
    await q.execute(sql`select pg_advisory_xact_lock(hashtext(${`prime:${userId}`}))`);
    const current = await latest(userId, q);
    const startsAt = current ? current.endsAt : now();
    const endsAt = new Date(startsAt.getTime() + plan.weeks * WEEK);
    await q.insert(entitlements).values({ userId, planId: plan.id, startsAt, endsAt, source });
    // Inside someone else's transaction the rides are posted once it has committed.
    if (q !== db) afterCommit(() => void Promise.resolve(onGranted?.(userId)).catch(() => {}));
    else await onGranted?.(userId);
    return endsAt;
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
      const rows = await db
        .select()
        .from(plans)
        .where(eq(plans.forSale, true))
        .orderBy(asc(plans.weeks));
      return rows.map(({ id, name, weeks, priceCents, discountCents }) => ({
        id,
        name,
        weeks,
        price: priceCents,
        discount: discountCents,
      }));
    },

    /** A plan that can be bought. Free-weeks plans are not for sale. */
    async plan(planId: string) {
      const [row] = await db
        .select()
        .from(plans)
        .where(and(eq(plans.id, planId), eq(plans.forSale, true)));
      return row;
    },

    /**
     * Adds a plan's weeks after whatever Prime time is left. Pass the open transaction to save
     * this together with something else; the daily rides are then posted after it commits.
     */
    async grant(
      userId: string,
      planId: string,
      source: 'purchase' | 'referral' | 'support',
      q: Orm = db,
    ) {
      const [plan] = await q.select().from(plans).where(eq(plans.id, planId));
      if (!plan) throw new HttpError(404, 'That plan is not available.');
      return extend(userId, plan, source, q);
    },

    /** Free weeks, e.g. a referral reward. Kept as a plan of its own so the plan on screen fits. */
    async grantWeeks(userId: string, weeks: number, source: 'referral' | 'support', q: Orm = db) {
      const id = `free-${weeks}`;
      await q
        .insert(plans)
        .values({ id, name: 'Prime', weeks, priceCents: 0, discountCents: 0, forSale: false })
        .onConflictDoNothing();
      return this.grant(userId, id, source, q);
    },
  };
}

export type PrimeService = ReturnType<typeof createPrimeService>;
