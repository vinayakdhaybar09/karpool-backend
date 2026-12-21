import type { Logger } from 'pino';
import type { Config } from '../../config.ts';
import type { Mailer } from './index.ts';

/** No email is sent: it is printed in the server log, without the address. */
export function createLocalMailer(logger: Logger, config: Pick<Config, 'NODE_ENV'>): Mailer {
  if (config.NODE_ENV === 'production') {
    throw new Error('The local mail provider is not allowed in production.');
  }
  return {
    async send({ to, subject, text }) {
      if (config.NODE_ENV === 'development') {
        logger.info(`Email to an address at ${to.split('@')[1]} | ${subject} | ${text}`);
      }
    },
  };
}
