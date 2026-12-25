import { and, desc, eq, ne, sql } from 'drizzle-orm';
import type { Orm } from '../../db/client.ts';
import { transact } from '../../db/locks.ts';
import { payments } from '../../db/schema.ts';
import { HttpError } from '../../http/errors.ts';
import type { PaymentProvider, PaymentReport } from '../../providers/payments/index.ts';
import type { PrimeService } from '../prime/service.ts';
import type { ReferralService } from '../referrals/service.ts';

export interface PaymentOptions {
  db: Orm;
  prime: PrimeService;
  referrals: Pick<ReferralService, 'firstPurchase' | 'rewards'>;
  provider: PaymentProvider;
  now: () => Date;
}

export type ReportResult = 'granted' | 'already-paid' | 'declined' | 'ignored';

/**
 * Buying Prime. The app never sends a price and never says a payment worked: Prime starts only
 * when the provider reports `paid`, here, in the same transaction that marks the payment paid.
 */
export function createPaymentService({ db, prime, referrals, provider, now }: PaymentOptions) {
  async function planOrFail(planId: string) {
    const plan = await prime.plan(planId);
    if (!plan) throw new HttpError(404, 'That plan is not available.');
    return plan;
  }

  const byRef = (ref: string) => eq(payments.providerRef, ref);

  return {
    /** Before tax. Tax is added at checkout, so it is not known yet: `null`. */
    async quote(planId: string) {
      const plan = await planOrFail(planId);
      return {
        plan: plan.priceCents,
        save: plan.discountCents,
        tax: null,
        total: plan.priceCents - plan.discountCents,
      };
    },

    /** Opens a checkout. An earlier one that was never paid stops working. */
    async checkout(userId: string, planId: string, origin: string): Promise<{ url: string }> {
      const plan = await planOrFail(planId);
      const total = plan.priceCents - plan.discountCents;
      const payment = await transact(db, async (tx) => {
        // Two checkouts started together must not both stay open.
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`checkout:${userId}`}))`);
        await tx
          .update(payments)
          .set({ status: 'void' })
          .where(and(eq(payments.userId, userId), eq(payments.status, 'pending')));
        const [row] = await tx
          .insert(payments)
          .values({
            userId,
            planId: plan.id,
            weeks: plan.weeks,
            provider: provider.name,
            planCents: plan.priceCents,
            discountCents: plan.discountCents,
            totalCents: total,
          })
          .returning({ id: payments.id });
        return row!;
      });
      try {
        const { ref, url } = await provider.createCheckout({
          paymentId: payment.id,
          amountCents: total,
          description: `Karpool Prime, ${plan.weeks} weeks`,
          origin,
        });
        await db.update(payments).set({ providerRef: ref }).where(eq(payments.id, payment.id));
        return { url };
      } catch {
        await db.update(payments).set({ status: 'void' }).where(eq(payments.id, payment.id));
        throw new HttpError(502, 'Could not open the payment page. Try again in a minute.');
      }
    },

    /**
     * What a provider's result does. Safe to call twice, and in any order with a newer checkout:
     * money that was taken always becomes Prime, once.
     */
    async report({ ref, outcome, amountCents, taxCents }: PaymentReport): Promise<ReportResult> {
      return transact(db, async (tx) => {
        const [payment] = await tx.select().from(payments).where(byRef(ref)).for('update');
        if (!payment) throw new HttpError(404, 'No payment has that reference.');

        if (outcome === 'declined') {
          if (payment.status !== 'pending') return 'ignored';
          await tx.update(payments).set({ status: 'declined' }).where(eq(payments.id, payment.id));
          return 'declined';
        }

        if (payment.status === 'paid') return 'already-paid';
        // A different amount is not our payment. Nothing is granted.
        if (amountCents !== payment.totalCents) {
          throw new HttpError(400, 'The amount paid does not match this checkout.');
        }
        const [earlier] = await tx
          .select({ id: payments.id })
          .from(payments)
          .where(
            and(
              eq(payments.userId, payment.userId),
              eq(payments.status, 'paid'),
              ne(payments.id, payment.id),
            ),
          )
          .limit(1);
        await tx
          .update(payments)
          .set({ status: 'paid', paidAt: now(), taxCents: taxCents ?? null })
          .where(eq(payments.id, payment.id));
        await prime.grant(payment.userId, payment.planId, 'purchase', tx);
        if (!earlier) await referrals.firstPurchase(tx, payment.userId);
        return 'granted';
      });
    },

    /** For the provider's own pages. Nothing is shown about anyone else's payment. */
    async lookup(ref: string) {
      const [row] = await db.select().from(payments).where(byRef(ref));
      return row && { status: row.status, amountCents: row.totalCents, weeks: row.weeks };
    },

    async hasPurchased(userId: string): Promise<boolean> {
      const [row] = await db
        .select({ id: payments.id })
        .from(payments)
        .where(and(eq(payments.userId, userId), eq(payments.status, 'paid')))
        .limit(1);
      return !!row;
    },

    /** Purchases and free weeks, newest first. Amounts include tax when it is known. */
    async transactions(userId: string) {
      const bought = await db
        .select()
        .from(payments)
        .where(and(eq(payments.userId, userId), eq(payments.status, 'paid')))
        .orderBy(desc(payments.paidAt))
        .limit(100);
      const free = await referrals.rewards(userId);
      return [
        ...bought.map((p) => ({
          id: p.id,
          kind: 'purchase' as const,
          weeks: p.weeks,
          amount: p.totalCents + (p.taxCents ?? 0),
          at: (p.paidAt ?? p.createdAt).toISOString(),
        })),
        ...free.map((r) => ({
          id: r.id,
          kind: 'free-weeks' as const,
          weeks: r.weeks,
          amount: null,
          at: r.at.toISOString(),
        })),
      ].sort((a, b) => b.at.localeCompare(a.at));
    },
  };
}

export type PaymentService = ReturnType<typeof createPaymentService>;
