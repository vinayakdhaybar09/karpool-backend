import { transact } from '../../db/locks.ts';
import { sql } from 'drizzle-orm';
import type { Orm } from '../../db/client.ts';
import { removeTravel } from '../rides/repository.ts';
import { HttpError } from '../../http/errors.ts';
import { createSessionRepository } from '../auth/repository.ts';
import { createCodeStore } from '../auth/codes.ts';
import { createCommuteService } from '../commutes/service.ts';
import { createCompanyRepository } from '../companies/repository.ts';
import { ratingColumns, shownRating } from '../ratings/stats.ts';
import { latestBirthDate, type Details, type DetailsPatch } from './details.ts';
import { createUserRepository, type UserChange, type UserRow } from './repository.ts';
import type { ProfileUpdate, UserResponse } from './schemas.ts';

export const TERMS_VERSION = '2026-12';

/** What account changes must do to rides and requests. The requests module fills this in. */
export interface UserHooks {
  /** Tells co-riders, frees their seats, and refuses during a ride. */
  closeTravel(tx: Orm, userId: string): Promise<void>;
  vehicleInUse(tx: Orm, userId: string, type: 'car' | 'bike'): Promise<boolean>;
  /** After the role or a vehicle changed: daily rides may now be possible, or no longer. */
  changed?(userId: string): Promise<void>;
}

export function createUserService(db: Orm, now: () => Date, secret: string, hooks?: UserHooks) {
  const repository = createUserRepository(db);
  const companies = createCompanyRepository(db);
  const commutes = createCommuteService(db);

  async function details(userId: string): Promise<Details> {
    const { profile, vehicles, contact } = await repository.details(userId);
    const vehicle = (type: 'car' | 'bike') => {
      const row = vehicles.find((v) => v.type === type);
      if (!row) return null;
      const { model, plate, state, fuel, color, insuranceUntil } = row;
      return {
        type,
        model,
        plate,
        state,
        fuel,
        color,
        insuranceUntil: insuranceUntil ?? '',
      } as NonNullable<Details['vehicles']['car']>;
    };
    return {
      designation: profile?.designation ?? '',
      skills: (profile?.skills ?? []) as Details['skills'],
      interests: (profile?.interests ?? []) as Details['interests'],
      birthDate: profile?.birthDate ?? '',
      linkedin: profile?.linkedin ?? '',
      showPhone: profile?.showPhone ?? false,
      vehicles: { car: vehicle('car'), bike: vehicle('bike') },
      emergencyContact: contact
        ? {
            name: contact.name,
            relationship: (contact.relationship ?? undefined) as NonNullable<
              Details['emergencyContact']
            >['relationship'],
            phone: contact.phone,
          }
        : null,
    };
  }

  /** The new company, or nothing when the request keeps the current one. */
  async function companyChange(user: UserRow, update: ProfileUpdate) {
    const { companyId, companyName } = update;
    if (companyId === undefined && companyName === undefined) return undefined;
    if (companyId) {
      if (companyId === user.companyId) return undefined;
      const company = isUuid(companyId) ? await companies.find(companyId) : undefined;
      if (!company) throw new HttpError(400, 'Choose your company again.');
      return { companyId: company.id, companyName: company.name };
    }
    const name = companyName?.trim() || null;
    const same = name?.toLowerCase() === user.companyName?.toLowerCase();
    return same || (!name && !user.companyName)
      ? undefined
      : { companyId: null, companyName: name };
  }

  /** What riders see of you: completed rides, and a rating only from the third one. */
  async function reputation(userId: string) {
    const result = await db.execute(sql`select
      (select count(*)::int from rides x where x.user_id = ${userId}::uuid and x.status = 'completed') as completed,
      ${ratingColumns(sql`${userId}::uuid`)}`);
    const row = result.rows[0] as { completed: number; reviews: number; rating_avg: number | null };
    return {
      completedRides: Number(row.completed),
      ...shownRating(Number(row.reviews), row.rating_avg),
    };
  }

  /** Everything the owner sees about themselves. Never use it for another person. */
  async function response(userId: string): Promise<UserResponse> {
    const user = await repository.findActive(userId);
    if (!user) throw new HttpError(401, 'Please sign in again.');
    const [own, commute, verified, stats] = await Promise.all([
      details(userId),
      commutes.find(userId),
      companies.hasWorkEmail(userId),
      reputation(userId),
    ]);
    return {
      id: user.id,
      firstName: user.firstName,
      lastName: user.lastName,
      phone: user.phone ?? '',
      workEmailVerified: verified,
      gender: user.gender ?? undefined,
      commuteRole: user.commuteRole ?? undefined,
      companyId: user.companyId,
      companyName: user.companyName,
      joinedAt: user.createdAt.toISOString(),
      ...stats,
      // The app reads a missing commute as "onboarding is not finished".
      commute: user.firstName && user.commuteRole ? commute : undefined,
      details: own,
    };
  }

  return {
    response,
    hasVehicle: (userId: string, type: 'car' | 'bike') => repository.hasVehicle(userId, type),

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

    async update(user: UserRow, update: ProfileUpdate): Promise<UserResponse> {
      const company = await companyChange(user, update);
      const { firstName, lastName, gender, commuteRole, photoUrl } = update;
      const change: UserChange = {
        ...(firstName !== undefined && { firstName }),
        ...(lastName !== undefined && { lastName }),
        ...(gender !== undefined && { gender }),
        ...(commuteRole !== undefined && { commuteRole }),
        // Real photos arrive in Phase 9. Until then only removing one means anything.
        ...(photoUrl === '' && { photoKey: null }),
        ...company,
      };
      await transact(db, async (tx) => {
        await createUserRepository(tx).update(user.id, change);
        // The tick belongs to the company it was earned for.
        if (company) await createCompanyRepository(tx).removeWorkEmail(user.id);
      });
      // A new company takes the work email tick away, which a motorcycle needs.
      if (commuteRole !== undefined || company) await hooks?.changed?.(user.id);
      return response(user.id);
    },

    /** After a work email is verified. */
    setCompany: (userId: string, company: { companyId: string; companyName: string }) =>
      repository.update(userId, company),

    async updateDetails(userId: string, patch: DetailsPatch): Promise<void> {
      if (patch.birthDate && patch.birthDate > latestBirthDate(now())) {
        throw new HttpError(400, 'You need to be 18 or older.');
      }
      const { vehicles, emergencyContact, birthDate, ...rest } = patch;
      await transact(db, async (tx) => {
        const scoped = createUserRepository(tx);
        await scoped.saveProfile(userId, {
          ...rest,
          ...(birthDate !== undefined && { birthDate: birthDate || null }),
        });
        if (vehicles) {
          for (const type of ['car', 'bike'] as const) {
            const vehicle = vehicles[type];
            if (vehicle === null && (await hooks?.vehicleInUse(tx, userId, type))) {
              throw new HttpError(
                409,
                `Someone is confirmed on an upcoming ride in your ${type === 'bike' ? 'motorcycle' : 'car'}. Cancel that ride first.`,
              );
            }
            await scoped.saveVehicle(
              userId,
              type,
              vehicle && {
                model: vehicle.model,
                plate: vehicle.plate,
                state: vehicle.state,
                fuel: vehicle.fuel,
                color: vehicle.color,
                insuranceUntil: vehicle.insuranceUntil || null,
              },
            );
          }
        }
        if (emergencyContact !== undefined) {
          await scoped.saveContact(
            userId,
            emergencyContact && {
              ...emergencyContact,
              relationship: emergencyContact.relationship ?? null,
            },
          );
        }
      });
      if (vehicles) await hooks?.changed?.(userId);
    },

    async deleteAccount(user: UserRow): Promise<void> {
      await transact(db, async (tx) => {
        await hooks?.closeTravel(tx, user.id);
        await createCompanyRepository(tx).removeWorkEmail(user.id);
        await createCommuteService(tx).remove(user.id);
        await removeTravel(tx, user.id);
        await createSessionRepository(tx).revokeAll(user.id, now());
        if (user.phone) await createCodeStore(tx, secret, now).forget('sms', user.phone);
        await createUserRepository(tx).erase(user.id, now());
      });
    },
  };
}

const isUuid = (value: string) => /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);

export type UserService = ReturnType<typeof createUserService>;
