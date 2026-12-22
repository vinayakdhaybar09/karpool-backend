import { eq } from 'drizzle-orm';
import { loadConfig, readEnvFile } from '../config.ts';
import { createPrimeService } from '../modules/prime/service.ts';
import { createDatabase } from './client.ts';
import { users } from './schema.ts';

/** Usage: npm run prime:grant -- +14155550123 [prime-4 | prime-12 | prime-24] */
const [phone = '', planId = 'prime-4'] = process.argv.slice(2);
const digits = phone.replace(/\D/g, '');
const number = `+${digits.length === 10 ? '1' : ''}${digits}`;

readEnvFile();
const config = loadConfig();
const database = createDatabase(config.DATABASE_URL);
try {
  const [user] = await database.orm.select().from(users).where(eq(users.phone, number));
  if (!user) throw new Error('No account has that number. Sign in with it first.');
  const prime = createPrimeService(database.orm, () => new Date());
  const endsAt = await prime.grant(user.id, planId, 'support');
  console.log(`Prime until ${endsAt.toDateString()} for the number ending ${number.slice(-4)}.`);
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
} finally {
  await database.close();
}
