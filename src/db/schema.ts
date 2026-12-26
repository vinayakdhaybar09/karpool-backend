// Change tables only through a new migration: npm run db:generate.
import {
  bigint,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { geographyLine, geographyPoint } from './geography.ts';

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

export interface RoadStep {
  name: string;
  distanceM: number;
}

/** Routes offered to a person, kept so a ride can only use a line the server made. */
export const routeOptions = pgTable(
  'route_options',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: owner(),
    stops: jsonb('stops').$type<{ latitude: number; longitude: number }[]>().notNull(),
    line: geographyLine('line').notNull(),
    distanceM: integer('distance_m').notNull(),
    durationS: integer('duration_s').notNull(),
    via: text('via').notNull(),
    roads: jsonb('roads').$type<RoadStep[]>().notNull(),
    expiresAt: at('expires_at').notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('route_options_user_id').on(t.userId)],
);

export const rides = pgTable(
  'rides',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: owner(),
    kind: text('kind', { enum: ['offer', 'request'] }).notNull(),
    poolType: text('pool_type', { enum: ['car', 'bike'] }).notNull(),
    status: text('status', { enum: ['upcoming', 'completed', 'expired', 'cancelled'] })
      .notNull()
      .default('upcoming'),
    fromPlace: jsonb('from_place').$type<StoredPlace>().notNull(),
    toPlace: jsonb('to_place').$type<StoredPlace>().notNull(),
    fromPoint: geographyPoint('from_point').notNull(),
    toPoint: geographyPoint('to_point').notNull(),
    viaPoints: jsonb('via_points').$type<StoredPlace[]>().notNull(),
    /** The whole route. Only its owner sees it. */
    line: geographyLine('line').notNull(),
    /** The route with both ends cut off. Matching, pickup and drop use only this. */
    openLine: geographyLine('open_line').notNull(),
    distanceM: integer('distance_m').notNull(),
    durationS: integer('duration_s').notNull(),
    via: text('via').notNull(),
    roads: jsonb('roads').$type<RoadStep[]>().notNull(),
    departAt: at('depart_at').notNull(),
    startedAt: at('started_at'),
    endedAt: at('ended_at'),
    seats: integer('seats').notNull(),
    seatsLeft: integer('seats_left').notNull(),
    priceCents: integer('price_cents'),
    commuteDate: date('commute_date', { mode: 'string' }),
    commuteLeg: text('commute_leg', { enum: ['morning', 'evening'] }),
    edited: boolean('edited').notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('rides_user_status').on(t.userId, t.status, t.departAt),
    index('rides_search').on(t.status, t.kind, t.poolType, t.departAt),
    index('rides_open_line').using('gist', t.openLine),
    index('rides_from_point').using('gist', t.fromPoint),
    index('rides_to_point').using('gist', t.toPoint),
    unique('rides_one_per_commute_leg').on(t.userId, t.commuteDate, t.commuteLeg),
  ],
);

export const plans = pgTable('plans', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  weeks: integer('weeks').notNull(),
  priceCents: integer('price_cents').notNull(),
  discountCents: integer('discount_cents').notNull(),
  /** False for the free-weeks plans that referral rewards use. They never appear in the shop. */
  forSale: boolean('for_sale').notNull().default(true),
});

/** Time with Prime, however it was given. */
export const entitlements = pgTable(
  'entitlements',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: owner(),
    planId: text('plan_id')
      .notNull()
      .references(() => plans.id),
    startsAt: at('starts_at').notNull(),
    endsAt: at('ends_at').notNull(),
    source: text('source', { enum: ['purchase', 'referral', 'support'] }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('entitlements_user_ends').on(t.userId, t.endsAt)],
);

/**
 * One try to buy Prime. The provider's side is a reference only; Prime starts when the
 * provider reports `paid`, in the same transaction that marks it paid.
 */
export const payments = pgTable(
  'payments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: owner(),
    planId: text('plan_id')
      .notNull()
      .references(() => plans.id),
    /** Copied from the plan, so a later price change does not rewrite history. */
    weeks: integer('weeks').notNull(),
    provider: text('provider').notNull(),
    providerRef: text('provider_ref').unique(),
    /** `void`: replaced by a newer checkout, or the provider could not start it. */
    status: text('status', { enum: ['pending', 'paid', 'declined', 'void'] })
      .notNull()
      .default('pending'),
    planCents: integer('plan_cents').notNull(),
    discountCents: integer('discount_cents').notNull(),
    /** Plan minus discount, before tax. */
    totalCents: integer('total_cents').notNull(),
    /** Known only once the provider reports it. */
    taxCents: integer('tax_cents'),
    createdAt: createdAt(),
    paidAt: at('paid_at'),
  },
  (t) => [
    index('payments_user_created').on(t.userId, t.createdAt),
    // A person has one open checkout; starting another voids the first.
    uniqueIndex('payments_one_pending')
      .on(t.userId)
      .where(sql`${t.status} = 'pending'`),
  ],
);

/**
 * The payment provider's record of a person, so a later purchase reuses it. Holds an id only:
 * the provider asks for the person's name and address itself.
 */
export const paymentCustomers = pgTable(
  'payment_customers',
  {
    userId: owner(),
    provider: text('provider').notNull(),
    customerId: text('customer_id').notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.provider] })],
);

/**
 * Every message a payment provider's webhook sent, by the provider's own id, so the same message
 * sent twice is answered but done once. `rejected`: it named a payment we could not accept.
 */
export const webhookEvents = pgTable('webhook_events', {
  id: text('id').primaryKey(),
  provider: text('provider').notNull(),
  type: text('type').notNull(),
  status: text('status', { enum: ['received', 'processed', 'ignored', 'rejected'] })
    .notNull()
    .default('received'),
  createdAt: createdAt(),
  processedAt: at('processed_at'),
});

/** The code a person shares. Made the first time it is needed. */
export const referralCodes = pgTable('referral_codes', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  code: text('code').notNull().unique(),
  createdAt: createdAt(),
});

/** A person has at most one referrer. It counts once the friend has bought Prime. */
export const referrals = pgTable(
  'referrals',
  {
    referredId: uuid('referred_id')
      .primaryKey()
      .references(() => users.id, { onDelete: 'cascade' }),
    referrerId: uuid('referrer_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
    qualifiedAt: at('qualified_at'),
  },
  (t) => [index('referrals_referrer').on(t.referrerId)],
);

/** Free weeks given at a milestone. Once per person and milestone. */
export const referralRewards = pgTable(
  'referral_rewards',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: owner(),
    friends: integer('friends').notNull(),
    weeks: integer('weeks').notNull(),
    createdAt: createdAt(),
  },
  (t) => [unique('referral_rewards_once').on(t.userId, t.friends)],
);

/** "I do not want to see this person." Works in both directions, everywhere. */
export const blocks = pgTable(
  'blocks',
  {
    blockerId: uuid('blocker_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    blockedId: uuid('blocked_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.blockerId, t.blockedId] }),
    index('blocks_blocked').on(t.blockedId),
  ],
);

/** Kept for the safety team, so a report outlives the people in it. Handling them comes later. */
export const reports = pgTable(
  'reports',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    reporterId: uuid('reporter_id').references(() => users.id, { onDelete: 'set null' }),
    reportedId: uuid('reported_id').references(() => users.id, { onDelete: 'set null' }),
    reason: text('reason', { enum: ['payment', 'abuse', 'no-show', 'unsafe', 'other'] }).notNull(),
    details: text('details').notNull().default(''),
    status: text('status', { enum: ['open', 'reviewed'] })
      .notNull()
      .default('open'),
    createdAt: createdAt(),
  },
  (t) => [index('reports_reported').on(t.reportedId)],
);

/** A stop saved with a request, so both people keep seeing what was agreed even if the road moves. */
export interface StoredStop {
  name: string;
  latitude: number;
  longitude: number;
  alongM: number;
  /** ISO time the driver gets there. */
  at: string;
}

/**
 * One row joins a driver's offer and a rider's seat request. Who asked is `sent_by`; the other answers.
 * Each person sees it from their own ride (see requests/view.ts).
 */
export const rideRequests = pgTable(
  'ride_requests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    offerRideId: uuid('offer_ride_id')
      .notNull()
      .references(() => rides.id, { onDelete: 'cascade' }),
    seekRideId: uuid('seek_ride_id')
      .notNull()
      .references(() => rides.id, { onDelete: 'cascade' }),
    sentBy: text('sent_by', { enum: ['driver', 'rider'] }).notNull(),
    status: text('status', {
      enum: ['waiting', 'accepted', 'declined', 'withdrawn', 'cancelled', 'expired'],
    })
      .notNull()
      .default('waiting'),
    /** Set when Karpool closed it: ride_full is the driver's doing, found_ride the rider's. */
    closeReason: text('close_reason', { enum: ['ride_full', 'found_ride'] }),
    cancelledBy: text('cancelled_by', { enum: ['driver', 'rider'] }),
    seats: integer('seats').notNull().default(1),
    /** Saved when the seat is accepted. US cents. */
    priceCents: integer('price_cents'),
    pickup: jsonb('pickup').$type<StoredStop>().notNull(),
    drop: jsonb('drop').$type<StoredStop>().notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    // Two rules in the database, not only in code, so simultaneous taps cannot break them.
    uniqueIndex('ride_requests_one_open_per_pair')
      .on(t.offerRideId, t.seekRideId)
      .where(sql`${t.status} in ('waiting', 'accepted')`),
    uniqueIndex('ride_requests_one_driver_per_seat_request')
      .on(t.seekRideId)
      .where(sql`${t.status} = 'accepted'`),
    index('ride_requests_offer').on(t.offerRideId, t.status),
    index('ride_requests_seek').on(t.seekRideId, t.status),
  ],
);

export const notifications = pgTable(
  'notifications',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: owner(),
    kind: text('kind', {
      enum: [
        'request',
        'accepted',
        'declined',
        'cancelled',
        'match',
        'reminder',
        'started',
        'rate',
        'changed',
      ],
    }).notNull(),
    /** Always the reader's own ride. */
    rideId: uuid('ride_id').references(() => rides.id, { onDelete: 'set null' }),
    title: text('title').notNull(),
    message: text('message').notNull(),
    /** Saying the same thing twice does nothing. */
    dedupeKey: text('dedupe_key').unique(),
    readAt: at('read_at'),
    createdAt: createdAt(),
  },
  (t) => [index('notifications_user').on(t.userId, t.createdAt)],
);

/**
 * What one person answered about another after a ride. `stars` is null for "We didn't ride",
 * which counts as answered but is not a rating. Who gave a rating is never sent to anyone.
 */
export const ratings = pgTable(
  'ratings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    requestId: uuid('request_id')
      .notNull()
      .references(() => rideRequests.id, { onDelete: 'cascade' }),
    raterId: uuid('rater_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    rateeId: uuid('ratee_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    stars: integer('stars'),
    createdAt: createdAt(),
  },
  (t) => [
    unique('ratings_one_per_person_per_request').on(t.requestId, t.raterId),
    index('ratings_ratee').on(t.rateeId),
    check('ratings_stars_range', sql`${t.stars} is null or ${t.stars} between 1 and 5`),
  ],
);

/**
 * The road for one direction of a daily commute, fetched once and reused every day.
 * `key` changes when the two ends or the vehicle type change, and then the row is replaced.
 */
export const commuteRoutes = pgTable(
  'commute_routes',
  {
    userId: owner(),
    leg: text('leg', { enum: ['morning', 'evening'] }).notNull(),
    key: text('key').notNull(),
    line: geographyLine('line').notNull(),
    distanceM: integer('distance_m').notNull(),
    durationS: integer('duration_s').notNull(),
    via: text('via').notNull(),
    roads: jsonb('roads').$type<RoadStep[]>().notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.leg] })],
);

/**
 * One chat per pair of people. The two ids are stored in order, so that the pair has one row
 * however it was started, even by both people at the same moment.
 */
export const conversations = pgTable(
  'conversations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userLow: uuid('user_low')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    userHigh: uuid('user_high')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
  },
  (t) => [
    unique('conversations_one_per_pair').on(t.userLow, t.userHigh),
    check('conversations_ordered', sql`${t.userLow} < ${t.userHigh}`),
    index('conversations_high').on(t.userHigh),
  ],
);

/** Each person's side of a chat: which of their rides it is about, and how far they have read. */
export const conversationMembers = pgTable(
  'conversation_members',
  {
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    userId: owner(),
    /** The member's own ride. Its places are the chat's title for them, never the other person's. */
    rideId: uuid('ride_id').references(() => rides.id, { onDelete: 'set null' }),
    /** The `seq` of the last message they have read. */
    readSeq: bigint('read_seq', { mode: 'number' }).notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.conversationId, t.userId] })],
);

export const messages = pgTable(
  'messages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** A stable order that never repeats, unlike a timestamp. Paging uses it. */
    seq: bigint('seq', { mode: 'number' }).notNull().unique().generatedAlwaysAsIdentity(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    senderId: uuid('sender_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    text: text('text').notNull(),
    /** Chosen by the app, so that sending again after a lost reply stores the message once. */
    clientId: text('client_id'),
    createdAt: createdAt(),
  },
  (t) => [
    index('messages_conversation').on(t.conversationId, t.seq),
    uniqueIndex('messages_one_per_client_id')
      .on(t.conversationId, t.senderId, t.clientId)
      .where(sql`${t.clientId} is not null`),
    check('messages_text_length', sql`char_length(${t.text}) between 1 and 1000`),
  ],
);

/**
 * A photo sent to the server. It starts `pending` (the address was given out), becomes `ready`
 * once the file arrived and was cleaned, and `used` once a profile or vehicle saved it.
 * Unused ones are deleted after a day. The file's name is the key, and it is the only name
 * anyone sees: `/photos/<key>`.
 */
export const uploads = pgTable(
  'uploads',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: owner(),
    key: text('key').notNull().unique(),
    status: text('status', { enum: ['pending', 'ready', 'used'] })
      .notNull()
      .default('pending'),
    /** Where it will be used: a profile photo is kept smaller than a car's. */
    kind: text('kind', { enum: ['profile', 'vehicle'] })
      .notNull()
      .default('vehicle'),
    /** What the phone said it would send. The real type is read from the file itself. */
    contentType: text('content_type').notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('uploads_status_created').on(t.status, t.createdAt)],
);
