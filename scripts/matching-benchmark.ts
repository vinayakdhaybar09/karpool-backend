/**
 * Fills the TEST database with 10,000 rides, times the matching query inside the database
 * and shows which indexes it uses. Run it alone: it empties the test tables first and last.
 *
 *   npx tsx scripts/matching-benchmark.ts
 */
import { sql } from 'drizzle-orm';
import { createDatabase } from '../src/db/client.ts';
import { matchQuery } from '../src/modules/matching/repository.ts';
import { emptyTables } from '../test/helpers.ts';
import { testDatabaseUrl } from '../test/database-url.ts';

const RIDES = 10_000;
const database = createDatabase(testDatabaseUrl());
const db = database.orm;
const now = new Date('2026-12-23T12:00:00Z');

try {
  await emptyTables(db);
  await db.execute(sql`
    insert into users (id, first_name, last_name, terms_accepted_at, terms_version)
    select gen_random_uuid(), 'Sample', 'Person' || g, now(), 'bench' from generate_series(1, 1000) g`);

  // Commuters around the Bay Area. Half leave in a morning rush, half in an evening one.
  await db.execute(sql`
    with u as (select id, row_number() over () as n from users),
    raw as (
      select g,
        st_makepoint(-122.25 + random() * 0.45, 37.25 + random() * 0.35) as a,
        st_makepoint(-122.25 + random() * 0.45, 37.25 + random() * 0.35) as b,
        case when g % 10 < 3 then 'offer' else 'request' end as kind,
        ${now.toISOString()}::timestamptz + make_interval(
          mins => (case when g % 2 = 0 then 0 else 540 end) + (random() * 180 - 90)::int) as at
      from generate_series(1, ${RIDES}) g
    )
    insert into rides (user_id, kind, pool_type, status, from_place, to_place, from_point, to_point,
      via_points, line, open_line, distance_m, duration_s, via, roads, depart_at, seats, seats_left,
      price_cents)
    select u.id, raw.kind, 'car', 'upcoming', '{}'::jsonb, '{}'::jsonb, raw.a::geography, raw.b::geography,
      '[]'::jsonb,
      st_makeline(raw.a, raw.b)::geography,
      st_linesubstring(st_makeline(raw.a, raw.b), 0.04, 0.96)::geography,
      st_distance(raw.a::geography, raw.b::geography)::int,
      (st_distance(raw.a::geography, raw.b::geography) / 10)::int,
      '', '[]'::jsonb, raw.at, case when raw.kind = 'offer' then 3 else 1 end,
      case when raw.kind = 'offer' then 3 else 1 end, case when raw.kind = 'offer' then 500 end
    from raw join u on u.n = (raw.g % 1000) + 1`);
  await db.execute(sql`analyze rides`);

  const viewers = (
    await db.execute(sql`
      select id, kind from rides where
        st_x(from_point::geometry) between -122.1 and -122.0 and distance_m between 10000 and 30000
      order by id limit 40`)
  ).rows as { id: string; kind: 'offer' | 'request' }[];

  const times: number[] = [];
  const indexes = new Set<string>();
  let matches = 0;
  let sample = '';
  for (const viewer of viewers) {
    const query = matchQuery({ rideId: viewer.id, kind: viewer.kind }, 'car', now);
    const plan = (await db.execute(sql`explain (analyze, format text) ${query}`)).rows.map((r) =>
      String((r as Record<string, unknown>)['QUERY PLAN']),
    );
    const execution = plan.find((line) => line.startsWith('Execution Time'));
    times.push(Number(execution?.match(/([\d.]+) ms/)?.[1]));
    for (const line of plan) {
      for (const found of line.matchAll(/(?:Index|Bitmap Index) Scan(?: using)? (\w+)/g)) {
        indexes.add(found[1]!);
      }
    }
    if (viewer.kind === 'request' && !sample) sample = plan.join('\n');
    matches += (await db.execute(query)).rows.length;
  }
  times.sort((a, b) => a - b);
  const at = (q: number) => times[Math.min(times.length - 1, Math.floor(q * times.length))]!;
  console.log(`${RIDES} rides, ${viewers.length} viewers, ${matches} matches found in total.`);
  console.log(
    `Time inside the database: median ${at(0.5).toFixed(1)} ms, 90th ${at(0.9).toFixed(1)} ms, worst ${at(1).toFixed(1)} ms.`,
  );
  console.log(`Indexes used: ${[...indexes].sort().join(', ') || 'none'}`);
  console.log('\nPlan for a rider:\n' + sample);
} finally {
  await emptyTables(db);
  await database.close();
}
