import { and, eq, isNull, lt, or } from 'drizzle-orm';
import type { Orm } from '../../db/client.ts';
import { users } from '../../db/schema.ts';

export type UserRow = typeof users.$inferSelect;

export function createUserRepository(db: Orm) {
  return {
    async findActive(id: string): Promise<UserRow | undefined> {
      const [row] = await db
        .select()
        .from(users)
        .where(and(eq(users.id, id), isNull(users.deletedAt)));
      return row;
    },

    /** Safe when two sign-ins for one new number arrive together. */
    async findOrCreateByPhone(phone: string, terms: { at: Date; version: string }) {
      await db
        .insert(users)
        .values({ phone, termsAcceptedAt: terms.at, termsVersion: terms.version })
        .onConflictDoNothing({ target: users.phone });
      const [row] = await db.select().from(users).where(eq(users.phone, phone));
      if (!row) throw new Error('The user was not saved.');
      return row;
    },

    async touch(id: string, at: Date, olderThan: Date): Promise<void> {
      await db
        .update(users)
        .set({ lastActiveAt: at })
        .where(
          and(eq(users.id, id), or(isNull(users.lastActiveAt), lt(users.lastActiveAt, olderThan))),
        );
    },
  };
}
