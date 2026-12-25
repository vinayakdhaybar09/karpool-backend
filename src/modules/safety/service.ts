import { and, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import type { Orm } from '../../db/client.ts';
import { blocks, reports, users } from '../../db/schema.ts';
import { shortName } from '../../lib/names.ts';
import { HttpError } from '../../http/errors.ts';
import type { ReportBody } from './schemas.ts';

const gone = () => new HttpError(404, 'This person is no longer on Karpool.');

/** What blocking must do to requests. The requests module fills this in. */
export interface SafetyHooks {
  blocked(tx: Orm, blockerId: string, blockedId: string): Promise<void>;
}

export function createSafetyService(db: Orm, hooks: SafetyHooks) {
  /** A person who has not left. An id that is not a UUID cannot belong to anyone. */
  async function livePerson(id: string) {
    if (!z.uuid().safeParse(id).success) throw gone();
    const [person] = await db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.id, id), isNull(users.deletedAt)));
    if (!person) throw gone();
    return person.id;
  }

  return {
    async blocked(userId: string) {
      const rows = await db
        .select({
          id: users.id,
          firstName: users.firstName,
          lastName: users.lastName,
          company: users.companyName,
        })
        .from(blocks)
        .innerJoin(users, eq(users.id, blocks.blockedId))
        .where(and(eq(blocks.blockerId, userId), isNull(users.deletedAt)))
        .orderBy(blocks.createdAt);
      return rows.map((r) => ({
        id: r.id,
        name: shortName(r.firstName, r.lastName),
        company: r.company || undefined,
      }));
    },

    /** Blocking twice is the same as blocking once. */
    async block(userId: string, id: string): Promise<void> {
      if (id === userId) throw new HttpError(400, 'You cannot block yourself.');
      const blockedId = await livePerson(id);
      await db.transaction(async (tx) => {
        await tx.insert(blocks).values({ blockerId: userId, blockedId }).onConflictDoNothing();
        // Upcoming requests between the two end quietly, and nobody is told why.
        await hooks.blocked(tx, userId, blockedId);
      });
    },

    async unblock(userId: string, id: string): Promise<void> {
      if (!z.uuid().safeParse(id).success) return;
      await db.delete(blocks).where(and(eq(blocks.blockerId, userId), eq(blocks.blockedId, id)));
    },

    /** A person who has since left or been blocked can still be reported. */
    async report(userId: string, input: ReportBody): Promise<void> {
      if (input.id === userId) throw new HttpError(400, 'You cannot report yourself.');
      const [person] = z.uuid().safeParse(input.id).success
        ? await db.select({ id: users.id }).from(users).where(eq(users.id, input.id))
        : [];
      if (!person) throw gone();
      await db.insert(reports).values({
        reporterId: userId,
        reportedId: person.id,
        reason: input.reason,
        details: input.details ?? '',
      });
    },
  };
}

export type SafetyService = ReturnType<typeof createSafetyService>;
