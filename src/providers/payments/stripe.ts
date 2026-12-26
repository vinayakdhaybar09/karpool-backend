import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Config } from '../../config.ts';
import {
  SignatureError,
  type PaymentProvider,
  type PaymentReport,
  type WebhookMessage,
} from './index.ts';

const API = 'https://api.stripe.com';
/** Stripe's own advice: refuse messages older than five minutes, so a copy cannot be replayed later. */
const TOLERANCE_SECONDS = 300;
/** Stripe's tax category "Software as a service (SaaS) - personal use". To be confirmed with an accountant. */
const TAX_CODE = 'txcd_10103000';

export interface StripeOptions {
  secretKey: string;
  /** Without it there is no webhook, and only the return page confirms a payment. */
  webhookSecret?: string;
  /** Ask Stripe Tax to add sales tax. */
  tax: boolean;
  now: () => Date;
  /** Replaced in tests. */
  fetch?: typeof fetch;
}

/** The parts of a Checkout Session that we read. Stripe sends many more. */
interface CheckoutSession {
  id: string;
  status?: string | null;
  payment_status?: string | null;
  amount_subtotal?: number | null;
  total_details?: { amount_tax?: number | null } | null;
}

/** Stripe takes nested values as `a[b][0][c]=...`. */
function form(values: Record<string, unknown>, prefix = ''): URLSearchParams {
  const out = new URLSearchParams();
  const add = (key: string, value: unknown) => {
    if (value === undefined || value === null) return;
    if (Array.isArray(value)) value.forEach((item, i) => add(`${key}[${i}]`, item));
    else if (typeof value === 'object')
      for (const [k, v] of Object.entries(value)) add(`${key}[${k}]`, v);
    else out.append(key, String(value));
  };
  for (const [k, v] of Object.entries(values)) add(prefix ? `${prefix}[${k}]` : k, v);
  return out;
}

/** What a finished (or failed) session means for our payment. `undefined`: nothing yet. */
export function reportOf(
  session: CheckoutSession,
  outcome?: 'declined',
): PaymentReport | undefined {
  const base = {
    ref: session.id,
    amountCents: session.amount_subtotal ?? 0,
    taxCents: session.total_details?.amount_tax ?? 0,
  };
  if (outcome === 'declined') return { ...base, outcome: 'declined' };
  // `complete` with `unpaid` is a bank payment that is still on its way: wait for the later message.
  if (session.payment_status === 'paid') return { ...base, outcome: 'paid' };
  return undefined;
}

/**
 * Stripe Checkout, through Stripe's web API directly (no extra library to install).
 * One-time payments in US dollars; Stripe collects the billing address and, if asked, adds sales tax.
 */
export function createStripePayments(options: StripeOptions): PaymentProvider {
  const { secretKey, webhookSecret, tax, now } = options;
  const send = options.fetch ?? fetch;

  async function call<T>(path: string, init: { method: 'GET' | 'POST'; body?: URLSearchParams }) {
    const res = await send(`${API}${path}`, {
      method: init.method,
      headers: {
        Authorization: `Bearer ${secretKey}`,
        ...(init.body && { 'Content-Type': 'application/x-www-form-urlencoded' }),
      },
      body: init.body,
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      // Stripe's reason, never the request: it holds nothing secret, but the key is in the headers.
      const detail = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
      throw new Error(
        `Stripe answered ${res.status}: ${detail.error?.message ?? 'no reason given'}`,
      );
    }
    return (await res.json()) as T;
  }

  function readWebhook(raw: Buffer, header: string | undefined): WebhookMessage {
    if (!webhookSecret) throw new SignatureError('No webhook secret is set.');
    const parts = (header ?? '').split(',').map((p) => p.trim().split('='));
    const timestamp = parts.find(([k]) => k === 't')?.[1];
    const signatures = parts.filter(([k]) => k === 'v1').map(([, v]) => v ?? '');
    if (!timestamp || !/^\d+$/.test(timestamp) || signatures.length === 0) {
      throw new SignatureError('The signature header is missing or malformed.');
    }
    const expected = createHmac('sha256', webhookSecret)
      .update(`${timestamp}.`)
      .update(raw)
      .digest();
    const matches = signatures.some((hex) => {
      const given = Buffer.from(hex, 'hex');
      return given.length === expected.length && timingSafeEqual(given, expected);
    });
    if (!matches) throw new SignatureError('The signature does not match.');
    if (Math.abs(now().getTime() / 1000 - Number(timestamp)) > TOLERANCE_SECONDS) {
      throw new SignatureError('The message is too old.');
    }

    const event = JSON.parse(raw.toString('utf8')) as {
      id: string;
      type: string;
      data?: { object?: CheckoutSession };
    };
    const session = event.data?.object;
    let report: PaymentReport | undefined;
    if (session && event.type === 'checkout.session.completed') report = reportOf(session);
    if (session && event.type === 'checkout.session.async_payment_succeeded') {
      report = reportOf(session);
    }
    if (session && event.type === 'checkout.session.async_payment_failed') {
      report = reportOf(session, 'declined');
    }
    return { id: event.id, type: event.type, report };
  }

  return {
    name: 'stripe',

    // Holds no personal details: Checkout asks the person for those itself.
    async createCustomer(userId) {
      const created = await call<{ id: string }>('/v1/customers', {
        method: 'POST',
        body: form({ metadata: { user_id: userId } }),
      });
      return created.id;
    },

    async createCheckout({ paymentId, amountCents, description, origin, customerId }) {
      const session = await call<{ id: string; url: string | null }>('/v1/checkout/sessions', {
        method: 'POST',
        body: form({
          mode: 'payment',
          client_reference_id: paymentId,
          customer: customerId,
          billing_address_collection: 'required',
          // `{CHECKOUT_SESSION_ID}` is filled in by Stripe. Our page asks Stripe what happened.
          success_url: `${origin}/checkout/done?session_id={CHECKOUT_SESSION_ID}`,
          cancel_url: `${origin}/checkout/done?status=closed`,
          line_items: [
            {
              quantity: 1,
              price_data: {
                currency: 'usd',
                unit_amount: amountCents,
                product_data: { name: description, ...(tax && { tax_code: TAX_CODE }) },
                // Our price is before tax. Tax is added on top.
                ...(tax && { tax_behavior: 'exclusive' }),
              },
            },
          ],
          ...(tax && {
            automatic_tax: { enabled: true },
            // Tax needs the address on the customer record, so Checkout may save it there.
            ...(customerId && { customer_update: { address: 'auto' } }),
          }),
        }),
      });
      if (!session.url) throw new Error('Stripe did not return a payment page address.');
      return { ref: session.id, url: session.url };
    },

    async verify(ref) {
      const session = await call<CheckoutSession>(
        `/v1/checkout/sessions/${encodeURIComponent(ref)}`,
        { method: 'GET' },
      );
      return reportOf(session);
    },

    ...(webhookSecret && { webhook: { header: 'stripe-signature', read: readWebhook } }),
  };
}

export function createStripeFromConfig(
  config: Pick<Config, 'STRIPE_SECRET_KEY' | 'STRIPE_WEBHOOK_SECRET' | 'STRIPE_TAX'>,
  now: () => Date,
): PaymentProvider {
  if (!config.STRIPE_SECRET_KEY) throw new Error('STRIPE_SECRET_KEY is not set.');
  return createStripePayments({
    secretKey: config.STRIPE_SECRET_KEY,
    webhookSecret: config.STRIPE_WEBHOOK_SECRET,
    tax: config.STRIPE_TAX,
    now,
  });
}
