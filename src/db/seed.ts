import { loadConfig, readEnvFile } from '../config.ts';
import { createCompanyRepository } from '../modules/companies/repository.ts';
import { createDatabase } from './client.ts';
import { seedSamplePeople } from './sample-people.ts';

/** Sample companies on reserved domains, matching the names the mock shows. */
const COMPANIES = [
  ['example.com', 'Example Corp'],
  ['example.org', 'Example Technologies'],
  ['example.net', 'Sample Labs'],
  ['demo.example', 'Demo Systems'],
] as const;

readEnvFile();
const config = loadConfig();
if (config.NODE_ENV === 'production') throw new Error('Sample data is not for production.');
const database = createDatabase(config.DATABASE_URL);
const repository = createCompanyRepository(database.orm);
for (const [domain, name] of COMPANIES) {
  if (!(await repository.findByDomain(domain))) await repository.createForDomain(domain, name);
}
// Optional times, local to the Bay Area: npm run db:seed -- 08:30 17:45
const [morning, evening] = process.argv.slice(2).filter((a) => /^\d{1,2}:\d{2}$/.test(a));
const people = await seedSamplePeople(database.orm, { morning, evening });
await database.close();
console.log(
  `Sample companies are in place, with ${people} sample people and their rides tomorrow.`,
);
