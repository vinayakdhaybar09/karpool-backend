import type { Logger } from 'pino';
import { HttpError } from '../../http/errors.ts';
import type { Limit } from '../../http/rate-limit.ts';
import type { Mailer } from './index.ts';
import { MailError } from './resend.ts';

const DAY = 24 * 3_600_000;

export interface GuardOptions {
  mailer: Mailer;
  /** The shared counter, in PostgreSQL. A refusal throws 429. */
  take: (key: string, limit: Limit) => Promise<void>;
  dailyCap: number;
  paused: boolean;
  logger: Pick<Logger, 'warn'>;
}

/**
 * Puts the owner's controls in front of a real mailer: a pause switch, a cap for the whole
 * day (so a flood of fake sign-ups cannot use up the plan or run up a bill), and a plain
 * message when sending fails. The per-person limits stay in the work-email service.
 */
export function createGuardedMailer({
  mailer,
  take,
  dailyCap,
  paused,
  logger,
}: GuardOptions): Mailer {
  return {
    async send(mail) {
      if (paused) throw new HttpError(503, 'Email is switched off for now. Try again later.');
      try {
        await take('mail:day', { max: dailyCap, windowMs: DAY });
      } catch (error) {
        if (error instanceof HttpError && error.status === 429) {
          logger.warn('The daily email cap was reached');
          throw new HttpError(503, 'We have sent a lot of emails today. Try again tomorrow.');
        }
        throw error;
      }
      try {
        await mailer.send(mail);
      } catch (error) {
        if (!(error instanceof MailError)) throw error;
        logger.warn({ retryable: error.retryable }, error.message);
        throw new HttpError(502, 'We could not send the email. Try again in a minute.');
      }
    },
  };
}
