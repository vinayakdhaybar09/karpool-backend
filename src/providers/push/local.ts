import type { Logger } from 'pino';
import type { Config } from '../../config.ts';
import type { PushSender } from './index.ts';

/** Nothing is sent. The log says only that one would have been, never who or what. */
export function createLocalPush(logger: Logger, config: Pick<Config, 'NODE_ENV'>): PushSender {
  if (config.NODE_ENV === 'production') {
    throw new Error('The local push provider is not allowed in production.');
  }
  return {
    async send() {
      if (config.NODE_ENV === 'development') logger.info('Push notification (not sent: local)');
    },
  };
}
