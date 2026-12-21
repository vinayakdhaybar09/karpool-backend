// Change tables only through a new migration: npm run db:generate.
import {
  boolean,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

const at = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const createdAt = () => at('created_at').notNull().defaultNow();
const updatedAt = () =>
  at('updated_at')
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  /** E.164. Emptied when an account is deleted, so the number can sign up again. */
  phone: text('phone').unique(),
  firstName: text('first_name').notNull().default(''),
  lastName: text('last_name').notNull().default(''),
  gender: text('gender', { enum: ['female', 'male', 'non-binary', 'undisclosed'] }),
  commuteRole: text('commute_role', { enum: ['driver', 'rider'] }),
  photoKey: text('photo_key'),
  timeZone: text('time_zone'),
  termsAcceptedAt: at('terms_accepted_at').notNull(),
  termsVersion: text('terms_version').notNull(),
  lastActiveAt: at('last_active_at'),
  /** The company the person chose. Verified only while a work email row exists. */
  companyId: uuid('company_id'),
  companyName: text('company_name'),
  deletedAt: at('deleted_at'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** A row that belongs to one user and goes when they do. */
const owner = () =>
  uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' });

export const sessions = pgTable(
  'sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    refreshHash: text('refresh_hash').notNull(),
    previousHash: text('previous_hash'),
    replacedAt: at('replaced_at'),
    expiresAt: at('expires_at').notNull(),
    revokedAt: at('revoked_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('sessions_user_id').on(t.userId)],
);

export const verificationCodes = pgTable(
  'verification_codes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    purpose: text('purpose', { enum: ['sms', 'work_email'] }).notNull(),
    target: text('target').notNull(),
    codeHash: text('code_hash').notNull(),
    attempts: integer('attempts').notNull().default(0),
    expiresAt: at('expires_at').notNull(),
    createdAt: createdAt(),
  },
  (t) => [unique('verification_codes_target').on(t.purpose, t.target)],
);

export const rateLimits = pgTable(
  'rate_limits',
  {
    key: text('key').notNull(),
    windowStart: at('window_start').notNull(),
    count: integer('count').notNull().default(1),
  },
  (t) => [primaryKey({ columns: [t.key, t.windowStart] })],
);

export const profiles = pgTable('profiles', {
  userId: owner().primaryKey(),
  designation: text('designation').notNull().default(''),
  skills: text('skills').array().notNull().default([]),
  interests: text('interests').array().notNull().default([]),
  birthDate: date('birth_date', { mode: 'string' }),
  linkedin: text('linkedin').notNull().default(''),
  showPhone: boolean('show_phone').notNull().default(false),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const vehicles = pgTable(
  'vehicles',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: owner(),
    type: text('type', { enum: ['car', 'bike'] }).notNull(),
    model: text('model').notNull(),
    plate: text('plate').notNull(),
    state: text('state').notNull(),
    fuel: text('fuel').notNull(),
    color: text('color').notNull(),
    insuranceUntil: date('insurance_until', { mode: 'string' }),
    photoKey: text('photo_key'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [unique('vehicles_one_per_type').on(t.userId, t.type)],
);

export const emergencyContacts = pgTable('emergency_contacts', {
  userId: owner().primaryKey(),
  name: text('name').notNull(),
  relationship: text('relationship'),
  phone: text('phone').notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const companies = pgTable('companies', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  createdAt: createdAt(),
});

export const companyDomains = pgTable('company_domains', {
  domain: text('domain').primaryKey(),
  companyId: uuid('company_id')
    .notNull()
    .references(() => companies.id, { onDelete: 'cascade' }),
  createdAt: createdAt(),
});

export const workEmails = pgTable('work_emails', {
  userId: owner().primaryKey(),
  email: text('email').notNull().unique(),
  companyId: uuid('company_id')
    .notNull()
    .references(() => companies.id),
  verifiedAt: at('verified_at').notNull(),
  createdAt: createdAt(),
});

export interface StoredPlace {
  id: string;
  name: string;
  address: string;
  latitude: number;
  longitude: number;
}

export const commutes = pgTable('commutes', {
  userId: owner().primaryKey(),
  home: jsonb('home').$type<StoredPlace>().notNull(),
  office: jsonb('office').$type<StoredPlace>().notNull(),
  leaveHome: text('leave_home').notNull(),
  leaveOffice: text('leave_office').notNull(),
  days: text('days').array().notNull(),
  timeZone: text('time_zone').notNull(),
  seats: integer('seats'),
  priceCents: integer('price_cents'),
  morningOn: boolean('morning_on').notNull().default(true),
  eveningOn: boolean('evening_on').notNull().default(true),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});
