import { sql, type SQL } from 'drizzle-orm';
import type { Orm } from '../../db/client.ts';
import type { RoadStep } from '../../db/schema.ts';
import { ratingColumns } from '../ratings/stats.ts';
import {
  GRACE_MS,
  MAX_MATCHES,
  MAX_TRIP_HOURS,
  MIN_RIDE_ALONG_M,
  NEAR_ROUTE_M,
  TIME_WINDOW_MS,
} from './limits.ts';

export interface MatchViewer {
  rideId: string;
  kind: 'offer' | 'request';
}

export interface MatchRow {
  rideId: string;
  personId: string;
  departAt: Date;
  priceCents: number | null;
  seats: number;
  firstName: string;
  lastName: string;
  company: string | null;
  role: string | null;
  /** Their profile photo, or null. Never a vehicle's. */
  photoKey: string | null;
  lastActiveAt: Date | null;
  joinedAt: Date;
  verified: boolean;
  completed: number;
  /** Ratings received, and their average. Shown only from the third (see ratings/stats.ts). */
  reviews: number;
  ratingAvg: number | null;
  pickLng: number;
  pickLat: number;
  dropLng: number;
  dropLat: number;
  pickAlongM: number;
  dropAlongM: number;
  pickAt: Date;
  dropAt: Date;
  pickDistanceM: number;
  dropDistanceM: number;
  /** The whole route's road names and its full length, to name the stops. */
  roads: RoadStep[];
  /** Stop names saved with a request. They win over the road names. */
  pickName?: string;
  dropName?: string;
  fullLengthM: number;
  cutM: number;
  /** The driver's open line as GeoJSON. Only read when the viewer needs a seat. */
  openLine: string | null;
}

/**
 * Rides of the opposite kind that fit one of your own, nearest in time first.
 *
 * The driver's side always uses `open_line`, the route with both ends cut off,
 * so a pickup or drop can never be closer to a driver's home than the open line is.
 * Pickup is the nearest point on that line to the rider's start. Drop is the nearest point
 * on what is left of the line after the pickup, so a route that passes the same area twice
 * still gets its drop after its pickup.
 *
 * Rides that already have a waiting or accepted request between them are left out, unless
 * `withOpenRequests` is set: sending the same request twice must find the first one.
 * `only` narrows the search to one ride, to check whether a pair still fits.
 */
export interface MatchOptions {
  only?: string;
  withOpenRequests?: boolean;
}

export function matchQuery(
  me: MatchViewer,
  pool: 'car' | 'bike',
  now: Date,
  options: MatchOptions = {},
): SQL {
  const driving = me.kind === 'offer';
  // Aliases are fixed words, never input.
  const driver = sql.raw(driving ? 'me' : 'c');
  const rider = sql.raw(driving ? 'c' : 'me');
  const wanted = driving ? 'request' : 'offer';
  const seatRule = driving ? sql`me.seats_left >= c.seats` : sql`c.seats_left >= me.seats`;
  const poolRule = driving
    ? // A motorcycle ride needs a verified work email on both sides.
      sql`and (me.pool_type <> 'bike' or we.user_id is not null)`
    : sql`and c.pool_type = ${pool}`;
  const windowSeconds = TIME_WINDOW_MS / 1000;

  return sql`
    with me as (select * from rides where id = ${me.rideId})
    select
      c.id as ride_id,
      c.user_id as person_id,
      c.depart_at,
      ${driver}.price_cents as price_cents,
      ${driving ? sql`c.seats` : sql`c.seats_left`} as seats,
      u.first_name, u.last_name, u.company_name as company, p.designation as role, u.photo_key,
      u.last_active_at, u.created_at as joined_at,
      (we.user_id is not null) as verified,
      (select count(*)::int from rides x where x.user_id = c.user_id and x.status = 'completed') as completed,
      ${ratingColumns(sql`c.user_id`)},
      st_x(k.pick_pt::geometry) as pick_lng, st_y(k.pick_pt::geometry) as pick_lat,
      st_x(k.drop_pt::geometry) as drop_lng, st_y(k.drop_pt::geometry) as drop_lat,
      m.pick_m as pick_along_m, m.drop_m as drop_along_m,
      m.pick_at, m.drop_at,
      st_distance(me.from_point, k.pick_pt) as pick_distance_m,
      st_distance(me.to_point, k.drop_pt) as drop_distance_m,
      ${driver}.roads as roads, a.full_len as full_length_m, m.cut_m,
      ${driving ? sql`null` : sql`st_asgeojson(c.open_line)::text`} as open_line
    from me
    join rides c on c.id <> me.id and c.user_id <> me.user_id
      and c.status = 'upcoming' and c.started_at is null and c.kind = ${wanted}
      and c.depart_at > ${new Date(now.getTime() - GRACE_MS).toISOString()}::timestamptz
      and c.depart_at between me.depart_at - make_interval(hours => ${MAX_TRIP_HOURS}::int)
                          and me.depart_at + make_interval(hours => ${MAX_TRIP_HOURS}::int)
      and st_dwithin(${driver}.open_line, ${rider}.from_point, ${NEAR_ROUTE_M}::float8)
      and st_dwithin(${driver}.open_line, ${rider}.to_point, ${NEAR_ROUTE_M}::float8)
    join users u on u.id = c.user_id and u.deleted_at is null
    left join profiles p on p.user_id = c.user_id
    left join work_emails we on we.user_id = c.user_id
    cross join lateral (
      select st_linelocatepoint(${driver}.open_line, ${rider}.from_point) as pf,
             st_length(${driver}.open_line) as len,
             st_length(${driver}.line) as full_len
    ) a
    cross join lateral (
      select case when a.pf < 0.999 then st_linesubstring(${driver}.open_line, a.pf, 1) end as rest
    ) b
    cross join lateral (
      select st_closestpoint(${driver}.open_line, ${rider}.from_point) as pick_pt,
             st_closestpoint(b.rest, ${rider}.to_point) as drop_pt,
             st_linelocatepoint(b.rest, ${rider}.to_point) as df
    ) k
    cross join lateral (
      select a.pf * a.len as pick_m,
             (a.pf + k.df * (1 - a.pf)) * a.len as drop_m,
             (a.full_len - a.len) / 2 as cut_m
    ) m2
    cross join lateral (
      select m2.pick_m, m2.drop_m, m2.cut_m,
        ${driver}.depart_at + make_interval(secs => ((m2.cut_m + m2.pick_m) / a.full_len * ${driver}.duration_s)::float8) as pick_at,
        ${driver}.depart_at + make_interval(secs => ((m2.cut_m + m2.drop_m) / a.full_len * ${driver}.duration_s)::float8) as drop_at
    ) m
    where st_dwithin(b.rest, ${rider}.to_point, ${NEAR_ROUTE_M}::float8)
      and m.drop_m - m.pick_m >= ${MIN_RIDE_ALONG_M}::float8
      and abs(extract(epoch from (m.pick_at - ${rider}.depart_at))) <= ${windowSeconds}::float8
      and ${seatRule}
      ${poolRule}
      -- A rider who already has a driver needs no more offers.
      and ${rider}.seats_left >= ${rider}.seats
      ${options.only ? sql`and c.id = ${options.only}::uuid` : sql``}
      ${
        options.withOpenRequests
          ? sql``
          : sql`and not exists (
        select 1 from ride_requests rr
        where rr.status in ('waiting', 'accepted')
          and rr.offer_ride_id = ${driver}.id and rr.seek_ride_id = ${rider}.id
      )`
      }
      and not exists (
        select 1 from blocks bl
        where (bl.blocker_id = me.user_id and bl.blocked_id = c.user_id)
           or (bl.blocker_id = c.user_id and bl.blocked_id = me.user_id)
      )
    order by abs(extract(epoch from (m.pick_at - ${rider}.depart_at))), c.id
    limit ${MAX_MATCHES}
  `;
}

export async function findMatches(
  db: Orm,
  me: MatchViewer,
  pool: 'car' | 'bike',
  now: Date,
  options: MatchOptions = {},
): Promise<MatchRow[]> {
  const result = await db.execute(matchQuery(me, pool, now, options));

  const date = (v: unknown) => new Date(v as string | Date);
  const num = (v: unknown) => Number(v);
  return result.rows.map((r) => {
    const row = r as Record<string, unknown>;
    return {
      rideId: String(row.ride_id),
      personId: String(row.person_id),
      departAt: date(row.depart_at),
      priceCents: row.price_cents === null ? null : num(row.price_cents),
      seats: num(row.seats),
      firstName: String(row.first_name),
      lastName: String(row.last_name),
      company: (row.company as string | null) || null,
      role: (row.role as string | null) || null,
      photoKey: (row.photo_key as string | null) || null,
      lastActiveAt: row.last_active_at ? date(row.last_active_at) : null,
      joinedAt: date(row.joined_at),
      verified: Boolean(row.verified),
      completed: num(row.completed),
      reviews: num(row.reviews),
      ratingAvg: row.rating_avg === null ? null : num(row.rating_avg),
      pickLng: num(row.pick_lng),
      pickLat: num(row.pick_lat),
      dropLng: num(row.drop_lng),
      dropLat: num(row.drop_lat),
      pickAlongM: num(row.pick_along_m),
      dropAlongM: num(row.drop_along_m),
      pickAt: date(row.pick_at),
      dropAt: date(row.drop_at),
      pickDistanceM: num(row.pick_distance_m),
      dropDistanceM: num(row.drop_distance_m),
      roads: row.roads as RoadStep[],
      fullLengthM: num(row.full_length_m),
      cutM: num(row.cut_m),
      openLine: (row.open_line as string | null) ?? null,
    };
  });
}
