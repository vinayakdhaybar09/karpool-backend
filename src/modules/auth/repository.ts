import { and, eq, isNull } from 'drizzle-orm';
import type { Orm } from '../../db/client.ts';
import { sessions } from '../../db/schema.ts';

export type SessionRow = typeof sessions.$inferSelect;
type NewSession = typeof sessions.$inferInsert;

export function createSessionRepository(db: Orm) {
  return {
    async create(session: NewSession): Promise<void> {
      await db.insert(sessions).values(session);
    },

    async find(id: string): Promise<SessionRow | undefined> {
      const [row] = await db.select().from(sessions).where(eq(sessions.id, id));
      return row;
    },

    async revoke(id: string, at: Date): Promise<void> {
      await db
        .update(sessions)
        .set({ revokedAt: at })
        .where(and(eq(sessions.id, id), isNull(sessions.revokedAt)));
    },

    async revokeAll(userId: string, at: Date): Promise<void> {
      await db
        .update(sessions)
        .set({ revokedAt: at })
        .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)));
    },

    /** Runs `work` while no other request can change this session. */
    locked<T>(
      id: string,
      work: (
        session: SessionRow | undefined,
        update: (change: Partial<NewSession>) => Promise<void>,
      ) => Promise<T>,
    ): Promise<T> {
      return db.transaction(async (tx) => {
        const [row] = await tx.select().from(sessions).where(eq(sessions.id, id)).for('update');
        return work(row, async (change) => {
          await tx.update(sessions).set(change).where(eq(sessions.id, id));
        });
      });
    },
  };
}

export type SessionRepository = ReturnType<typeof createSessionRepository>;
