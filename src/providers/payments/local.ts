import { randomBytes } from 'node:crypto';
import { Router } from 'express';
import type { Config } from '../../config.ts';
import type { PaymentProvider, PaymentReport } from './index.ts';

const page = (title: string, body: string) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
body{font-family:-apple-system,system-ui,sans-serif;margin:0;padding:24px;background:#f6f6f7;color:#17171a}
main{max-width:420px;margin:0 auto;background:#fff;border-radius:16px;padding:24px}
.tag{display:inline-block;background:#fff3cd;border-radius:8px;padding:2px 8px;font-size:12px;margin-bottom:12px}
h1{font-size:22px;margin:0 0 8px}p{color:#55555c;line-height:1.4}
.amount{font-size:32px;font-weight:700;margin:16px 0}
button{width:100%;font-size:17px;padding:14px;border-radius:12px;border:0;margin-top:10px}
.pay{background:#1a7f4b;color:#fff}.decline{background:#e9e9ec;color:#17171a}
</style></head><body><main><span class="tag">Test payment: no real money</span>${body}</main></body></html>`;

const dollars = (cents: number) => `$${(cents / 100).toFixed(2)}`;

/**
 * Works like Stripe Checkout, without money: a page on this server with Pay and Decline.
 * Pressing a button reports the result to the same code a real webhook will use.
 */
export function createLocalPayments(config: Pick<Config, 'NODE_ENV'>): PaymentProvider {
  if (config.NODE_ENV === 'production') {
    throw new Error('The local payment provider is not allowed in production.');
  }
  return {
    name: 'local',
    async createCheckout({ origin }) {
      const ref = randomBytes(18).toString('base64url');
      return { ref, url: `${origin}/dev/pay/${ref}` };
    },
  };
}

/** What the local pages need from the payments module. */
export interface CheckoutPages {
  lookup(
    ref: string,
  ): Promise<
    | { status: 'pending' | 'paid' | 'declined' | 'void'; amountCents: number; weeks: number }
    | undefined
  >;
  report(report: PaymentReport): Promise<unknown>;
}

/** The pages of the local provider. Mounted only when it is the provider in use. */
export function localPaymentRoutes(payments: CheckoutPages): Router {
  const router = Router();

  router.get('/dev/pay/:ref', async (req, res) => {
    const ref = String(req.params.ref);
    const payment = await payments.lookup(ref);
    res.type('html');
    if (!payment) {
      res
        .status(404)
        .send(
          page(
            'Not found',
            '<h1>Payment not found</h1><p>Go back to the Karpool app and start again.</p>',
          ),
        );
    } else if (payment.status !== 'pending') {
      const text =
        payment.status === 'paid'
          ? 'This payment is done. Go back to the Karpool app.'
          : 'This checkout is no longer open. Go back to the Karpool app and start again.';
      res.send(page('Checkout closed', `<h1>Checkout closed</h1><p>${text}</p>`));
    } else {
      const to = encodeURIComponent(ref);
      res.send(
        page(
          'Pay for Prime',
          `<h1>Karpool Prime</h1><p>${payment.weeks} weeks</p><div class="amount">${dollars(payment.amountCents)}</div>
<form method="post" action="/dev/pay/${to}/pay"><button class="pay">Pay</button></form>
<form method="post" action="/dev/pay/${to}/decline"><button class="decline">Decline</button></form>`,
        ),
      );
    }
  });

  for (const outcome of ['paid', 'declined'] as const) {
    router.post(`/dev/pay/:ref/${outcome === 'paid' ? 'pay' : 'decline'}`, async (req, res) => {
      const ref = String(req.params.ref);
      const payment = await payments.lookup(ref);
      if (!payment || payment.status !== 'pending') {
        res.redirect(303, '/checkout/done?status=closed');
        return;
      }
      await payments.report({ ref, outcome, amountCents: payment.amountCents, taxCents: 0 });
      res.redirect(303, `/checkout/done?status=${outcome}`);
    });
  }
  return router;
}
