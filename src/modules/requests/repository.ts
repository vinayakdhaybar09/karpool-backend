import { sql } from 'drizzle-orm';
import type { Orm } from '../../db/client.ts';
import type { StoredStop } from '../../db/schema.ts';
import { distanceM } from '../../lib/geo.ts';
import type { MatchRow } from '../matching/repository.ts';
import { shapeMatch } from '../matching/service.ts';
import { RATING_WINDOW_MS, ratingColumns } from '../ratings/stats.ts';
import type { RideRow } from '../rides/service.ts';
import { photoPath } from '../uploads/keys.ts';
import type { RidePerson, RideRequest } from './schemas.ts';
import { viewOf, type RequestFacts, type Role } from './view.ts';

interface Row {
  request_id: string;
  status: RequestFacts['status'];
  sent_by: Role;
  close_reason: RequestFacts['closeReason'];
  cancelled_by: Role | null;
  created_at: string | Date;
  price_cents: number | null;
  pickup: StoredStop;
  drop: StoredStop;
  ride_id: string;
  person_id: string;
  depart_at: string | Date;
  c_seats: number;
  c_seats_left: number;
  first_name: string;
  last_name: string;
  company: string | null;
  role: string | null;
  phone: string | null;
  show_phone: boolean | null;
  last_active_at: string | Date | null;
  joined_at: string | Date;
  verified: boolean;
  completed: number;
  reviews: number;
  rating_avg: number | null;
  offer_status: string;
  offer_ended_at: string | Date | null;
  answered: boolean;
  my_stars: number | null;
  open_line: string;
  car_model: string | null;
  car_color: string | null;
  car_plate: string | null;
  car_state: string | null;
  photo_key: string | null;
  car_photo_key: string | null;
}

const date = (v: string | Date) => new Date(v);

/**
 * The other person's ride in every request on one of yours. Pickup and drop are the ones saved
 * with the request; only their distance from you is worked out here, from your own start and end.
 * Exact start and end of a driver are never read: the route is `open_line`, which is cut at both ends.
 */
async function rowsFor(db: Orm, mine: RideRow, acceptedOnly: boolean): Promise<Row[]> {
  const blocked = sql`exists (
    select 1 from blocks b2
    where (b2.blocker_id = ${mine.userId}::uuid and b2.blocked_id = c.user_id)
       or (b2.blocker_id = c.user_id and b2.blocked_id = ${mine.userId}::uuid))`;
  const result = await db.execute(sql`
    select rr.id as request_id, rr.status, rr.sent_by, rr.close_reason, rr.cancelled_by, rr.created_at,
      coalesce(rr.price_cents, o.price_cents) as price_cents, rr.pickup, rr."drop",
      c.id as ride_id, c.user_id as person_id, c.depart_at, c.seats as c_seats, c.seats_left as c_seats_left,
      u.first_name, u.last_name, u.company_name as company, u.phone, u.last_active_at, u.created_at as joined_at,
      p.designation as role, p.show_phone,
      (we.user_id is not null) as verified,
      (select count(*)::int from rides x where x.user_id = c.user_id and x.status = 'completed') as completed,
      ${ratingColumns(sql`c.user_id`)},
      o.status as offer_status, o.ended_at as offer_ended_at,
      exists (select 1 from ratings mine where mine.request_id = rr.id and mine.rater_id = ${mine.userId}::uuid) as answered,
      (select mine.stars from ratings mine where mine.request_id = rr.id and mine.rater_id = ${mine.userId}::uuid) as my_stars,
      st_asgeojson(c.open_line)::text as open_line,
      v.model as car_model, v.color as car_color, v.plate as car_plate, v.state as car_state,
      -- Blocking hides photos, even on a seat that is already confirmed.
      case when ${blocked} then null else u.photo_key end as photo_key,
      case when ${blocked} then null else v.photo_key end as car_photo_key
    from ride_requests rr
    join rides o on o.id = rr.offer_ride_id
    join rides s on s.id = rr.seek_ride_id
    join rides c on c.id = case when o.id = ${mine.id}::uuid then s.id else o.id end
    join users u on u.id = c.user_id and u.deleted_at is null
    left join profiles p on p.user_id = u.id
    left join work_emails we on we.user_id = u.id
    left join vehicles v on v.user_id = c.user_id and v.type = c.pool_type and c.kind = 'offer'
    where (rr.offer_ride_id = ${mine.id}::uuid or rr.seek_ride_id = ${mine.id}::uuid)
      ${
        acceptedOnly
          ? sql`and rr.status = 'accepted'`
          : sql`and (rr.status = 'accepted' or not exists (
              select 1 from blocks bl
              where (bl.blocker_id = ${mine.userId}::uuid and bl.blocked_id = c.user_id)
                 or (bl.blocker_id = c.user_id and bl.blocked_id = ${mine.userId}::uuid)))`
      }
    order by rr.created_at desc, rr.id
    limit 200`);
  return result.rows as unknown as Row[];
}

function matchOf(row: Row, mine: RideRow, now: Date) {
  const needsSeat = mine.kind === 'request';
  const near = (stop: StoredStop, from: { latitude: number; longitude: number }) =>
    distanceM(from, stop);
  const matchRow: MatchRow = {
    rideId: row.ride_id,
    personId: row.person_id,
    departAt: date(row.depart_at),
    priceCents: row.price_cents,
    // Seats a rider needs, or seats free in a driver's car.
    seats: needsSeat ? row.c_seats_left : row.c_seats,
    firstName: row.first_name,
    lastName: row.last_name,
    company: row.company,
    role: row.role,
    photoKey: row.photo_key,
    lastActiveAt: row.last_active_at ? date(row.last_active_at) : null,
    joinedAt: date(row.joined_at),
    verified: row.verified,
    completed: row.completed,
    reviews: Number(row.reviews),
    ratingAvg: row.rating_avg === null ? null : Number(row.rating_avg),
    pickLng: row.pickup.longitude,
    pickLat: row.pickup.latitude,
    dropLng: row.drop.longitude,
    dropLat: row.drop.latitude,
    pickAlongM: row.pickup.alongM,
    dropAlongM: row.drop.alongM,
    pickAt: date(row.pickup.at),
    dropAt: date(row.drop.at),
    pickDistanceM: near(row.pickup, mine.fromPlace),
    dropDistanceM: near(row.drop, mine.toPlace),
    roads: [],
    fullLengthM: 1,
    cutM: 0,
    pickName: row.pickup.name,
    dropName: row.drop.name,
    openLine: needsSeat ? row.open_line : null,
  };
  return shapeMatch(matchRow, needsSeat, now);
}

export async function listFor(db: Orm, mine: RideRow, now: Date): Promise<RideRequest[]> {
  const viewer: Role = mine.kind === 'offer' ? 'driver' : 'rider';
  return (await rowsFor(db, mine, false)).map((row) => {
    const view = viewOf(
      {
        sentBy: row.sent_by,
        status: row.status,
        closeReason: row.close_reason,
        cancelledBy: row.cancelled_by,
      },
      viewer,
    );
    return {
      id: row.request_id,
      rideId: mine.id,
      ...view,
      createdAt: date(row.created_at).toISOString(),
      match: matchOf(row, mine, now),
    };
  });
}

/** Confirmed co-riders. A plate and phone are shown only here, and only if allowed. */
export async function peopleFor(db: Orm, mine: RideRow, now: Date): Promise<RidePerson[]> {
  return (await rowsFor(db, mine, true)).map((row) => ({
    requestId: row.request_id,
    match: matchOf(row, mine, now),
    // The phone only while the ride is still ahead, and only if they chose to share it.
    ...(mine.status === 'upcoming' && row.show_phone && row.phone ? { phone: row.phone } : {}),
    // A rider sees their driver's car. A driver is never shown a rider's.
    ...(mine.kind === 'request' && row.car_plate
      ? {
          vehicle: {
            model: row.car_model ?? '',
            color: row.car_color ?? '',
            plate: row.car_plate,
            state: row.car_state ?? '',
            ...(row.car_photo_key ? { photoUrl: photoPath(row.car_photo_key) } : {}),
          },
        }
      : {}),
    // Owed until answered, for 7 days after the ride ended.
    canRate:
      row.offer_status === 'completed' &&
      !!row.offer_ended_at &&
      !row.answered &&
      now.getTime() <= date(row.offer_ended_at).getTime() + RATING_WINDOW_MS,
    ...(row.answered ? { myStars: row.my_stars } : {}),
  }));
}
