import { writeFileSync } from 'node:fs';
import { format } from 'prettier';
import { loadDocument } from './build-document.ts';

const json = await format(JSON.stringify(loadDocument()), { parser: 'json' });
writeFileSync('docs/api/openapi.json', json);
console.log('Wrote docs/api/openapi.json');
