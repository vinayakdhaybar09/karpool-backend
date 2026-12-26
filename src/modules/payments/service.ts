import { and, desc, eq, ne, sql } from 'drizzle-orm';
import type { Logger } from 'pino';
import type { Orm } from '../../db/client.ts';
import { transact } from '../../db/locks.ts';
import { paymentCustomers, payments, webhookEvents } from '../../db/schema.ts';
import { HttpError } from '../../http/errors.ts';
import type {
  PaymentProvider,
  PaymentReport,
  WebhookMessage,
} from '../../providers/payments/index.ts';
import type { PrimeService } from '../prime/service.ts';
import type { ReferralService } from '../referrals/service.ts';

export interface PaymentOptions {
  db: Orm;
  prime: PrimeService;
  referrals: Pick<ReferralService, 'firstPurchase' | 'rewards'>;
  provider: PaymentProvider;
  now: () => Date;
  /** Without one, nothing is logged. */
  logger?: Pick<Logger, 'info' | 'warn'>;
}

export type ReportResult = 'granted' | 'already-paid' | 'declined' | 'ignored';
/** What the person is told when they come back from the payment page. */
export type CheckoutOutcome = 'paid' | 'processing' | 'declined' | 'closed' | 'problem';

/**
 * Buying Prime. The app never sends a price and never says a payment worked: Prime starts only
 * when the provider reports `paid`, here, in the same transaction that marks the payment paid.
 */
export function createPaymentService({
  db,
  prime,
  referrals,
  provider,
  now,
  logger,
}: PaymentOptions) {
  async function planOrFail(planId: string) {
    const plan = await prime.plan(planId);
    if (!plan) throw new HttpError(404, 'That plan is not available.');
    return plan;
  }

  const byRef = (ref: string) => eq(payments.providerRef, ref);

  /** The provider's record of this person, made the first time. Only providers that keep one. */
  async function customerFor(userId: string): Promise<string | undefined> {
    if (!provider.createCustomer) return undefined;
    const mine = and(
      eq(paymentCustomers.userId, userId),
      eq(paymentCustomers.provider, provider.name),
    );
    const [have] = await db.select().from(paymentCustomers).where(mine);
    if (have) return have.customerId;
    const customerId = await provider.createCustomer(userId);
    // Two first purchases at once: the first saved one wins and the other record stays unused.
    await db
      .insert(paymentCustomers)
      .values({ userId, provider: provider.name, customerId })
      .onConflictDoNothing();
    const [saved] = await db.select().from(paymentCustomers).where(mine);
    return saved?.customerId ?? customerId;
  }

  /**
   * What a provider's result does. Safe to call twice, and in any order with a newer checkout:
   * money that was taken always becomes Prime, once.
   */
  async function report({
    ref,
    outcome,
    amountCents,
    taxCents,
  }: PaymentReport): Promise<ReportResult> {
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
  }

  const statusOf = async (ref: string) => {
    const [row] = await db.select({ status: payments.status }).from(payments).where(byRef(ref));
    return row?.status;
  };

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
          customerId: await customerFor(userId),
        });
        await db.update(payments).set({ providerRef: ref }).where(eq(payments.id, payment.id));
        return { url };
      } catch {
        await db.update(payments).set({ status: 'void' }).where(eq(payments.id, payment.id));
        throw new HttpError(502, 'Could not open the payment page. Try again in a minute.');
      }
    },

    report,

    /**
     * The person came back from the provider's page: ask the provider what happened, so Prime
     * does not depend on a webhook that may be late. The same safe call the webhook makes.
     */
    async confirm(ref: string): Promise<CheckoutOutcome> {
      let status = await statusOf(ref);
      if (!status) return 'closed';
      // A checkout replaced by a newer one can still have been paid: ask about it too.
      if ((status === 'pending' || status === 'void') && provider.verify) {
        try {
          const result = await provider.verify(ref);
          if (result) await report(result);
        } catch (error) {
          if (error instanceof HttpError) {
            logger?.warn({ status: error.status }, 'A payment did not match its checkout');
            return 'problem';
          }
          // The provider could not be asked just now. The webhook may still confirm it.
          logger?.warn('The payment provider could not be asked about a checkout');
          return 'processing';
        }
        status = await statusOf(ref);
      }
      if (status === 'paid') return 'paid';
      if (status === 'declined') return 'declined';
      return status === 'pending' ? 'processing' : 'closed';
    },

    /**
     * A message from the provider's webhook, already checked. Done here, in one local database
     * step with no outside call, so there is no job to lose. Each message id is kept, so a copy
     * is answered without doing it again; the report itself is safe to repeat anyway.
     */
    async webhook(message: WebhookMessage): Promise<'done' | 'duplicate'> {
      const [fresh] = await db
        .insert(webhookEvents)
        .values({ id: message.id, provider: provider.name, type: message.type })
        .onConflictDoNothing()
        .returning({ id: webhookEvents.id });
      if (!fresh) {
        const [seen] = await db
          .select({ status: webhookEvents.status })
          .from(webhookEvents)
          .where(eq(webhookEvents.id, message.id));
        // Still `received`: an earlier try stopped half way. Doing it again is safe.
        if (seen && seen.status !== 'received') return 'duplicate';
      }
      let status: 'processed' | 'ignored' | 'rejected' = 'ignored';
      if (message.report) {
        try {
          await report(message.report);
          status = 'processed';
        } catch (error) {
          // A payment we do not know, or one that does not match. Retrying cannot fix it.
          if (!(error instanceof HttpError)) throw error;
          status = 'rejected';
          logger?.warn(
            { type: message.type, status: error.status },
            'A payment message was refused',
          );
        }
      } else if (/refund|dispute/.test(message.type)) {
        // Refunds are not built yet (Q14). Someone has to look at these in the dashboard.
        logger?.warn({ type: message.type }, 'A refund or dispute was reported');
      }
      await db
        .update(webhookEvents)
        .set({ status, processedAt: now() })
        .where(eq(webhookEvents.id, message.id));
      return 'done';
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
