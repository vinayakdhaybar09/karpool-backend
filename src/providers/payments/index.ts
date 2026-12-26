/**
 * Takes a person's money for Prime. Only the payments module knows this interface.
 * Stripe Checkout is the real version; a local page with no money stands in for development.
 */
export interface PaymentProvider {
  /** Saved on every payment, so we know whose reference it is. */
  readonly name: string;
  /**
   * Opens a payment page and returns its address and the provider's reference for it.
   * The result comes back later, through a `PaymentReport`, never through this call.
   */
  createCheckout(input: {
    paymentId: string;
    amountCents: number;
    description: string;
    /** The address the person's phone used to reach this server, for pages on this server. */
    origin: string;
    /** The provider's record of this person, if it keeps one (see `createCustomer`). */
    customerId?: string;
  }): Promise<{ ref: string; url: string }>;
  /** Makes the provider's record of a person. Only providers that keep one have this. */
  createCustomer?(userId: string): Promise<string>;
  /**
   * Asks the provider what happened to a checkout. `undefined`: nothing to report yet
   * (still open, still processing, or expired). Used when the person comes back to our page.
   */
  verify?(ref: string): Promise<PaymentReport | undefined>;
  /** Reads a message the provider sent to the webhook. Present only when it can be checked. */
  webhook?: {
    /** The request header that carries the signature. */
    header: string;
    read(raw: Buffer, signature: string | undefined): WebhookMessage;
  };
}

/** A message from a provider's webhook, after its signature was checked. */
export interface WebhookMessage {
  /** The provider's id for this message, the same on every delivery. */
  id: string;
  type: string;
  /** What it means for a payment, when it is about one that finished. */
  report?: PaymentReport;
}

/** The webhook's signature was missing, wrong or too old. */
export class SignatureError extends Error {}

/** What a provider (or its webhook) tells the server. The same call for every provider. */
export interface PaymentReport {
  ref: string;
  outcome: 'paid' | 'declined';
  /** What the provider took, before tax, in whole US cents. */
  amountCents: number;
  /** Sales tax the provider added, if it knows. */
  taxCents?: number;
}
