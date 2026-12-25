import { and, eq, inArray } from 'drizzle-orm';
import type { Orm } from './client.ts';
import { profiles, rides, users, vehicles } from './schema.ts';
import { trimPath, type Point } from '../lib/geo.ts';
import { createPrimeService } from '../modules/prime/service.ts';
import { suggestPrice } from '../modules/rides/pricing.ts';
import { createLocalRouting } from '../providers/routing/local.ts';

/** Fictional Bay Area people on reserved 555-01xx numbers. Never for production. */
const ZONE = 'America/Los_Angeles';

// The app's own sample trip, so the saved road line is used.
const home = place('p-home', 'Maple Court Apartments', 'Sunnyvale, CA', 37.3688, -122.0363);
const office = place(
  'p-office',
  'Example Technologies',
  'University Ave, Palo Alto, CA',
  37.4419,
  -122.143,
);

function place(id: string, name: string, address: string, latitude: number, longitude: number) {
  return { id, name, address, latitude, longitude };
}

/** A start or end beside the road, so a rider is not exactly on it. */
const near = (p: ReturnType<typeof place>, north: number, east: number) =>
  place(`${p.id}-near`, `Near ${p.name}`, p.address, p.latitude + north, p.longitude + east);

interface Sample {
  phone: string;
  firstName: string;
  lastName: string;
  company: string;
  role: string;
  gender: 'female' | 'male';
  kind: 'offer' | 'request';
  /** "morning" is home to office, "evening" the way back. */
  leg: 'morning' | 'evening';
  seats: number;
  /** Minutes after the leg's start time. */
  after: number;
  car?: { model: string; plate: string; color: string };
}

const SAMPLE: Sample[] = [
  {
    phone: '+14155550101',
    firstName: 'Emily',
    lastName: 'Chen',
    company: 'Example Corp',
    role: 'Consultant',
    gender: 'female',
    kind: 'offer',
    leg: 'morning',
    seats: 3,
    after: 0,
    car: { model: 'Toyota Camry', plate: '8SMP101', color: 'silver' },
  },
  {
    phone: '+14155550102',
    firstName: 'Marcus',
    lastName: 'Jones',
    company: 'Sample Labs',
    role: 'Project Manager',
    gender: 'male',
    kind: 'offer',
    leg: 'evening',
    seats: 2,
    after: 0,
    car: { model: 'Honda CR-V', plate: '8SMP102', color: 'blue' },
  },
  {
    phone: '+14155550103',
    firstName: 'Priya',
    lastName: 'Patel',
    company: 'Demo Systems',
    role: 'System Administrator',
    gender: 'female',
    kind: 'request',
    leg: 'morning',
    seats: 1,
    after: 5,
  },
  {
    phone: '+14155550104',
    firstName: 'Daniel',
    lastName: 'Kim',
    company: 'Example Corp',
    role: 'Developer',
    gender: 'male',
    kind: 'request',
    leg: 'evening',
    seats: 1,
    after: 5,
  },
];

/** The UTC moment for a local date and HH:mm in the Bay Area. */
function localToUtc(day: string, time: string): Date {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  const [hh, mm] = time.split(':').map(Number) as [number, number];
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: ZONE,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
  }).formatToParts(new Date(guess));
  const get = (type: string) => Number(parts.find((p) => p.type === type)!.value);
  const shown = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'));
  return new Date(guess - (shown - guess));
}

/** Tomorrow's date where the Bay Area is. */
function tomorrow(now: Date): string {
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: ZONE }).format(
    new Date(now.getTime() + 24 * 3_600_000),
  );
  return day;
}

/**
 * Four people with rides tomorrow, along the app's sample trip: two drivers and two riders.
 * Running it again replaces their rides, so the times stay in the future.
 */
export async function seedSamplePeople(
  db: Orm,
  options: { morning?: string; evening?: string; now?: Date } = {},
): Promise<number> {
  const now = options.now ?? new Date();
  const day = tomorrow(now);
  const start = { morning: options.morning ?? '08:00', evening: options.evening ?? '17:30' };
  const routing = createLocalRouting();
  const prime = createPrimeService(db, () => now);

  for (const person of SAMPLE) {
    const fields = {
      firstName: person.firstName,
      lastName: person.lastName,
      gender: person.gender,
      commuteRole: person.kind === 'offer' ? ('driver' as const) : ('rider' as const),
      companyName: person.company,
      timeZone: ZONE,
      lastActiveAt: now,
    };
    const [existing] = await db.select().from(users).where(eq(users.phone, person.phone));
    const user =
      existing ??
      (
        await db
          .insert(users)
          .values({ phone: person.phone, ...fields, termsAcceptedAt: now, termsVersion: 'sample' })
          .returning()
      )[0]!;
    if (existing) await db.update(users).set(fields).where(eq(users.id, user.id));
    await db
      .insert(profiles)
      .values({ userId: user.id, designation: person.role })
      .onConflictDoUpdate({ target: profiles.userId, set: { designation: person.role } });
    if (person.car) {
      await db
        .insert(vehicles)
        .values({ userId: user.id, type: 'car', state: 'CA', fuel: 'gas', ...person.car })
        .onConflictDoUpdate({
          target: [vehicles.userId, vehicles.type],
          set: { model: person.car.model, plate: person.car.plate, color: person.car.color },
        });
    }
    await prime.grant(user.id, 'prime-4', 'support');

    // A rider's trip is a little off the road; a driver's is the whole sample trip.
    const morning = person.leg === 'morning';
    const [a, b] = morning ? [home, office] : [office, home];
    const from = person.kind === 'offer' ? a : near(a, 0.004, 0.005);
    const to = person.kind === 'offer' ? b : near(b, -0.003, 0.004);
    const [route] = await routing.routes([from, to]);
    const line: Point[] = route!.path;
    const point = (p: ReturnType<typeof place>): Point => ({
      latitude: p.latitude,
      longitude: p.longitude,
    });
    const departAt = new Date(localToUtc(day, start[person.leg]).getTime() + person.after * 60_000);

    await db
      .delete(rides)
      .where(and(eq(rides.userId, user.id), inArray(rides.status, ['upcoming', 'cancelled'])));
    await db.insert(rides).values({
      userId: user.id,
      kind: person.kind,
      poolType: 'car',
      fromPlace: from,
      toPlace: to,
      fromPoint: point(from),
      toPoint: point(to),
      viaPoints: [],
      line,
      openLine: trimPath(line),
      distanceM: route!.distanceM,
      durationS: route!.durationS,
      via: route!.via,
      roads: route!.roads,
      departAt,
      seats: person.kind === 'offer' ? person.seats : 1,
      seatsLeft: person.kind === 'offer' ? person.seats : 1,
      priceCents:
        person.kind === 'offer' ? suggestPrice(route!.distanceM, person.seats).suggested : null,
      createdAt: now,
    });
  }
  return SAMPLE.length;
}
