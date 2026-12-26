import { randomUUID } from 'node:crypto';
import type { Mail, Mailer } from './index.ts';

const API = 'https://api.resend.com/emails';
const WAITS_MS = [500, 1500];

/** Resend could not send the email. `message` never holds an address, a code or the key. */
export class MailError extends Error {
  /** False when asking again cannot help (a wrong key, a recipient Resend refuses). */
  readonly retryable: boolean;

  constructor(message: string, retryable: boolean) {
    super(message);
    this.retryable = retryable;
  }
}

export interface ResendOptions {
  apiKey: string;
  /** `Karpool <no-reply@our-domain>`. Resend sends only from a verified domain. */
  from: string;
  /** Replaced in tests. */
  fetch?: typeof fetch;
  /** Replaced in tests, so a retry does not wait. */
  sleep?: (ms: number) => Promise<void>;
}

/**
 * What a failure means, in words for the person running the server. Resend's own message can
 * repeat the recipient's address, so it is never copied.
 */
function reasonFor(status: number): string {
  if (status === 401 || status === 403) {
    return 'Resend refused it: check RESEND_API_KEY, and that EMAIL_FROM is on a verified domain (without one, Resend sends only to the address you signed up with)';
  }
  if (status === 422 || status === 400) return 'Resend did not accept the email as written';
  if (status === 429) return 'Resend says we are sending too fast';
  return `Resend answered ${status}`;
}

/**
 * Resend, through its web API directly. One idempotency key for all tries of one email, so a
 * retry after a lost answer cannot send it twice. Only network errors, 429 and 5xx are retried.
 */
export function createResendMailer(options: ResendOptions): Mailer {
  const send = options.fetch ?? fetch;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  return {
    async send({ to, subject, text }: Mail) {
      const key = randomUUID();
      const body = JSON.stringify({ from: options.from, to: [to], subject, text });
      let last = new MailError('The email could not be sent', true);
      for (let attempt = 0; attempt <= WAITS_MS.length; attempt++) {
        if (attempt > 0) await sleep(WAITS_MS[attempt - 1]!);
        try {
          const res = await send(API, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${options.apiKey}`,
              'Content-Type': 'application/json',
              'Idempotency-Key': key,
            },
            body,
            signal: AbortSignal.timeout(10_000),
          });
          if (res.ok) return;
          const retryable = res.status === 429 || res.status >= 500;
          last = new MailError(reasonFor(res.status), retryable);
          if (!retryable) throw last;
        } catch (error) {
          if (error instanceof MailError && !error.retryable) throw error;
          // A timeout or a lost connection: worth another try.
          if (!(error instanceof MailError))
            last = new MailError('Resend could not be reached', true);
        }
      }
      throw last;
    },
  };
}
