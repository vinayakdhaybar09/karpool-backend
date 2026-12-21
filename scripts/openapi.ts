import { writeFileSync } from 'node:fs';
import { format } from 'prettier';
import { createApp } from '../src/app.ts';
import { createLogger } from '../src/http/logging.ts';
import { buildDocument } from '../src/http/openapi.ts';

// Building the app loads every route module, which registers its operations.
createApp({
  config: { NODE_ENV: 'test' },
  logger: createLogger('silent'),
  pingDatabase: async () => {},
});
const json = await format(JSON.stringify(buildDocument()), { parser: 'json' });
writeFileSync('docs/api/openapi.json', json);
console.log('Wrote docs/api/openapi.json');
