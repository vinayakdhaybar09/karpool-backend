/**
 * Takes a person's money for Prime. Only the payments module knows this interface.
 * The real version (Stripe Checkout) arrives in Phase 11; until then a local page stands in.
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
  }): Promise<{ ref: string; url: string }>;
}

/** What a provider (or its webhook) tells the server. The same call for every provider. */
export interface PaymentReport {
  ref: string;
  outcome: 'paid' | 'declined';
  /** What the provider took, before tax, in whole US cents. */
  amountCents: number;
  /** Sales tax the provider added, if it knows. */
  taxCents?: number;
}
