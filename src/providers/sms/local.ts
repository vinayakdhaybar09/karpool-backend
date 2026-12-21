import { randomInt } from 'node:crypto';
import type { Logger } from 'pino';
import type { Config } from '../../config.ts';
import type { Orm } from '../../db/client.ts';
import { createCodeStore } from '../../modules/auth/codes.ts';
import type { SmsVerifier } from './index.ts';

export interface LocalSmsOptions {
  db: Orm;
  logger: Logger;
  now: () => Date;
  config: Pick<Config, 'NODE_ENV' | 'JWT_SECRET' | 'DEV_OTP_CODE'>;
}

export const newCode = (fixed?: string) => fixed ?? String(randomInt(10_000)).padStart(4, '0');

/** No SMS is sent: the code is printed in the server log. */
export function createLocalSmsVerifier({ db, logger, now, config }: LocalSmsOptions): SmsVerifier {
  if (config.NODE_ENV === 'production') {
    throw new Error('The local SMS provider is not allowed in production.');
  }
  const codes = createCodeStore(db, config.JWT_SECRET, now);
  return {
    async send(phone) {
      const code = newCode(config.DEV_OTP_CODE);
      await codes.save('sms', phone, code);
      if (config.NODE_ENV === 'development') {
        logger.info(`Sign-in code for the number ending ${phone.slice(-4)}: ${code}`);
      }
    },
    check: (phone, code) => codes.use('sms', phone, code),
  };
}
