import type { Orm } from '../../db/client.ts';
import { HttpError } from '../../http/errors.ts';
import { createUserRepository, type UserRow } from './repository.ts';
import type { UserResponse } from './schemas.ts';

export const TERMS_VERSION = '2026-12';

export function createUserService(db: Orm, now: () => Date) {
  const repository = createUserRepository(db);
  return {
    async signInByPhone(phone: string) {
      // The phone screen says that continuing accepts the terms.
      const user = await repository.findOrCreateByPhone(phone, {
        at: now(),
        version: TERMS_VERSION,
      });
      if (user.deletedAt) throw new HttpError(403, 'This account was closed. Contact support.');
      return user;
    },

    /** The signed-in user, noting at most once a minute that they were here. */
    async active(id: string): Promise<UserRow | undefined> {
      const user = await repository.findActive(id);
      const minuteAgo = new Date(now().getTime() - 60_000);
      if (user && (!user.lastActiveAt || user.lastActiveAt < minuteAgo)) {
        await repository.touch(id, now(), minuteAgo);
      }
      return user;
    },

    toResponse(user: UserRow): UserResponse {
      return {
        id: user.id,
        firstName: user.firstName,
        lastName: user.lastName,
        phone: user.phone ?? '',
        workEmailVerified: false,
        gender: user.gender ?? undefined,
        commuteRole: user.commuteRole ?? undefined,
        joinedAt: user.createdAt.toISOString(),
      };
    },
  };
}

export type UserService = ReturnType<typeof createUserService>;
