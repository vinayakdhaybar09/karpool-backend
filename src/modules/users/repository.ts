import { and, eq, isNull, lt, or } from 'drizzle-orm';
import type { Orm } from '../../db/client.ts';
import { emergencyContacts, profiles, users, vehicles } from '../../db/schema.ts';

export type UserRow = typeof users.$inferSelect;
export type UserChange = Partial<typeof users.$inferInsert>;
export type ProfileChange = Omit<Partial<typeof profiles.$inferInsert>, 'userId'>;
export type VehicleValues = Omit<typeof vehicles.$inferInsert, 'userId' | 'type' | 'id'>;
type ContactValues = Omit<typeof emergencyContacts.$inferInsert, 'userId'>;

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

    async update(id: string, change: UserChange): Promise<void> {
      if (Object.keys(change).length) {
        await db.update(users).set(change).where(eq(users.id, id));
      }
    },

    async touch(id: string, at: Date, olderThan: Date): Promise<void> {
      await db
        .update(users)
        .set({ lastActiveAt: at })
        .where(
          and(eq(users.id, id), or(isNull(users.lastActiveAt), lt(users.lastActiveAt, olderThan))),
        );
    },

    async details(userId: string) {
      const [[profile], cars, [contact]] = await Promise.all([
        db.select().from(profiles).where(eq(profiles.userId, userId)),
        db.select().from(vehicles).where(eq(vehicles.userId, userId)),
        db.select().from(emergencyContacts).where(eq(emergencyContacts.userId, userId)),
      ]);
      return { profile, vehicles: cars, contact };
    },

    async saveProfile(userId: string, change: ProfileChange): Promise<void> {
      if (!Object.keys(change).length) return;
      await db
        .insert(profiles)
        .values({ userId, ...change })
        .onConflictDoUpdate({
          target: profiles.userId,
          set: { ...change, updatedAt: new Date() },
        });
    },

    async saveVehicle(userId: string, type: 'car' | 'bike', value: VehicleValues | null) {
      if (!value) {
        await db.delete(vehicles).where(and(eq(vehicles.userId, userId), eq(vehicles.type, type)));
        return;
      }
      await db
        .insert(vehicles)
        .values({ userId, type, ...value })
        .onConflictDoUpdate({
          target: [vehicles.userId, vehicles.type],
          set: { ...value, updatedAt: new Date() },
        });
    },

    async vehiclePhotoKey(userId: string, type: 'car' | 'bike'): Promise<string | null> {
      const [row] = await db
        .select({ key: vehicles.photoKey })
        .from(vehicles)
        .where(and(eq(vehicles.userId, userId), eq(vehicles.type, type)));
      return row?.key ?? null;
    },

    async hasVehicle(userId: string, type: 'car' | 'bike'): Promise<boolean> {
      const [row] = await db
        .select({ id: vehicles.id })
        .from(vehicles)
        .where(and(eq(vehicles.userId, userId), eq(vehicles.type, type)));
      return !!row;
    },

    async saveContact(userId: string, value: ContactValues | null) {
      if (!value) {
        await db.delete(emergencyContacts).where(eq(emergencyContacts.userId, userId));
        return;
      }
      await db
        .insert(emergencyContacts)
        .values({ userId, ...value })
        .onConflictDoUpdate({
          target: emergencyContacts.userId,
          set: { ...value, updatedAt: new Date() },
        });
    },

    /** Removes personal data and frees the number. The bare row stays for others' history. */
    async erase(userId: string, at: Date): Promise<void> {
      await db.delete(profiles).where(eq(profiles.userId, userId));
      await db.delete(vehicles).where(eq(vehicles.userId, userId));
      await db.delete(emergencyContacts).where(eq(emergencyContacts.userId, userId));
      await db
        .update(users)
        .set({
          phone: null,
          firstName: 'Deleted',
          lastName: 'account',
          gender: null,
          commuteRole: null,
          photoKey: null,
          timeZone: null,
          companyId: null,
          companyName: null,
          deletedAt: at,
        })
        .where(eq(users.id, userId));
    },
  };
}
