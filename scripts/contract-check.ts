import { contractDifferences } from '../src/modules/contract/compare.ts';
import {
  missingOperations,
  operationsOf,
  readAppContract,
} from '../src/modules/contract/contract.ts';
import { loadDocument } from './build-document.ts';

const app = readAppContract();
const server = loadDocument();
const missing = missingOperations(app, server);
const { breaking, notSent } = contractDifferences(app, server);

console.log(`Not built yet: ${missing.length} of ${operationsOf(app).length} app operations.`);
for (const { method, path } of missing) console.log(`  ${method.toUpperCase()} ${path}`);
if (notSent.length) {
  console.log(`\nOptional reply fields not sent yet:\n  ${notSent.join('\n  ')}`);
}
if (breaking.length) {
  console.error(`\nDifferent from the app's contract:\n  ${breaking.join('\n  ')}`);
  process.exit(1);
}
console.log('\nEverything built matches the contract.');
