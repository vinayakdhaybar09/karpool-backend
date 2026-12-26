import { createApp } from '../src/app.ts';
import { createDatabase } from '../src/db/client.ts';
import { createLogger } from '../src/http/logging.ts';
import { buildDocument } from '../src/http/openapi.ts';

/** Building the app loads every route module, which registers its operations. */
export function loadDocument() {
  createApp({
    config: {
      NODE_ENV: 'test',
      JWT_SECRET: 'only-used-to-build-the-document-offline',
      ACCESS_TOKEN_MINUTES: 15,
      MIN_APP_VERSION: '1.0.0',
      ORS_BASE_URL: 'https://api.heigit.org',
      STORAGE_DIR: './storage',
      PAYMENT_PROVIDER: 'local',
      MAIL_PROVIDER: 'local',
      MAIL_DAILY_CAP: 90,
      MAIL_PAUSED: false,
      STRIPE_TAX: false,
    },
    logger: createLogger('silent'),
    db: createDatabase('postgres://unused@127.0.0.1:1/unused').orm,
    pingDatabase: async () => {},
  });
  return buildDocument();
}
