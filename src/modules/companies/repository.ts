import { and, asc, eq, ilike, ne } from 'drizzle-orm';
import type { Orm } from '../../db/client.ts';
import { companies, companyDomains, workEmails } from '../../db/schema.ts';

export function createCompanyRepository(db: Orm) {
  return {
    async search(query: string) {
      const pattern = `%${query.replace(/[\\%_]/g, '\\$&')}%`;
      return db
        .select({ id: companies.id, name: companies.name })
        .from(companies)
        .where(ilike(companies.name, pattern))
        .orderBy(asc(companies.name))
        .limit(20);
    },

    async find(id: string) {
      const [row] = await db.select().from(companies).where(eq(companies.id, id));
      return row;
    },

    async findByDomain(domain: string) {
      const [row] = await db
        .select({ id: companies.id, name: companies.name })
        .from(companyDomains)
        .innerJoin(companies, eq(companies.id, companyDomains.companyId))
        .where(eq(companyDomains.domain, domain));
      return row;
    },

    /** Two people from a new company may arrive together: the domain decides which row stays. */
    async createForDomain(domain: string, name: string) {
      await db.transaction(async (tx) => {
        const [company] = await tx.insert(companies).values({ name }).returning();
        if (!company) throw new Error('The company was not saved.');
        const claimed = await tx
          .insert(companyDomains)
          .values({ domain, companyId: company.id })
          .onConflictDoNothing()
          .returning();
        if (!claimed.length) await tx.delete(companies).where(eq(companies.id, company.id));
      });
    },

    async hasWorkEmail(userId: string): Promise<boolean> {
      const [row] = await db
        .select({ userId: workEmails.userId })
        .from(workEmails)
        .where(eq(workEmails.userId, userId));
      return !!row;
    },

    async emailTakenByAnother(email: string, userId: string): Promise<boolean> {
      const [row] = await db
        .select({ userId: workEmails.userId })
        .from(workEmails)
        .where(and(eq(workEmails.email, email), ne(workEmails.userId, userId)));
      return !!row;
    },

    async saveWorkEmail(userId: string, email: string, companyId: string, at: Date) {
      const value = { email, companyId, verifiedAt: at };
      await db
        .insert(workEmails)
        .values({ userId, ...value })
        .onConflictDoUpdate({ target: workEmails.userId, set: value });
    },

    async removeWorkEmail(userId: string): Promise<void> {
      await db.delete(workEmails).where(eq(workEmails.userId, userId));
    },
  };
}
