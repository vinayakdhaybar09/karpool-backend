import { createApp } from '../src/app.ts';
import { createLogger } from '../src/http/logging.ts';
import { buildDocument } from '../src/http/openapi.ts';
import { contractDifferences } from '../src/modules/contract/compare.ts';
import {
  missingOperations,
  operationsOf,
  readAppContract,
} from '../src/modules/contract/contract.ts';

createApp({
  config: { NODE_ENV: 'test' },
  logger: createLogger('silent'),
  pingDatabase: async () => {},
});
const app = readAppContract();
const server = buildDocument();
const missing = missingOperations(app, server);
const differences = contractDifferences(app, server);

console.log(`Not built yet: ${missing.length} of ${operationsOf(app).length} app operations.`);
for (const { method, path } of missing) console.log(`  ${method.toUpperCase()} ${path}`);
if (differences.length) {
  console.error(`\nDifferent from the app's contract:\n  ${differences.join('\n  ')}`);
  process.exit(1);
}
console.log('\nEverything built matches the contract.');
