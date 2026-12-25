import { and, count, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Orm } from '../../db/client.ts';
import { blocks, profiles, rides, users, workEmails } from '../../db/schema.ts';
import { shortName } from '../../lib/names.ts';
import { photoPath } from '../uploads/keys.ts';
import { HttpError } from '../../http/errors.ts';
import { ratingColumns, shownRating } from '../ratings/stats.ts';
import type { Person } from './schemas.ts';

export function createPeopleService(db: Orm) {
  return {
    /**
     * What a co-rider's profile shows. A person who left, or is blocked either way,
     * looks the same as one who never existed. Never a phone, email, birth date or plate.
     */
    async profile(viewerId: string, id: string): Promise<Person> {
      const missing = () => new HttpError(404, 'This person is no longer on Karpool.');
      if (!z.uuid().safeParse(id).success) throw missing();
      const [row] = await db
        .select({
          user: users,
          designation: profiles.designation,
          skills: profiles.skills,
          interests: profiles.interests,
          verified: sql<boolean>`${workEmails.userId} is not null`,
        })
        .from(users)
        .leftJoin(profiles, eq(profiles.userId, users.id))
        .leftJoin(workEmails, eq(workEmails.userId, users.id))
        .where(
          and(
            eq(users.id, id),
            isNull(users.deletedAt),
            sql`not exists (select 1 from ${blocks} where
              (${blocks.blockerId} = ${viewerId} and ${blocks.blockedId} = ${id}) or
              (${blocks.blockerId} = ${id} and ${blocks.blockedId} = ${viewerId}))`,
          ),
        );
      if (!row) throw missing();
      const [done] = await db
        .select({ n: count() })
        .from(rides)
        .where(and(eq(rides.userId, id), eq(rides.status, 'completed')));
      const [stats] = (await db.execute(sql`select ${ratingColumns(sql`${id}::uuid`)}`)).rows as {
        reviews: number;
        rating_avg: number | null;
      }[];
      const { user } = row;
      return {
        id: user.id,
        name: shortName(user.firstName, user.lastName),
        gender: user.gender ?? 'undisclosed',
        company: user.companyName || undefined,
        role: row.designation || undefined,
        photoUrl: photoPath(user.photoKey),
        // Shown only from the third rating.
        ...shownRating(Number(stats?.reviews ?? 0), stats?.rating_avg ?? null),
        workEmailVerified: row.verified,
        completedRides: done?.n ?? 0,
        skills: row.skills?.length ? row.skills : undefined,
        interests: row.interests?.length ? row.interests : undefined,
        joinedAt: user.createdAt.toISOString(),
      };
    },
  };
}

export type PeopleService = ReturnType<typeof createPeopleService>;
