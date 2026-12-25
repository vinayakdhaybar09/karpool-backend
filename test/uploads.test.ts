import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { uploads } from '../src/db/schema.ts';
import { createLocalFiles } from '../src/providers/files/local.ts';
import { emptyTables, testConfig, testDatabase } from './helpers.ts';
import { offerTrip, scenario, seatTrip, vehicle } from './scenario.ts';

vi.setConfig({ testTimeout: 60_000 });

const s = scenario();
const { db } = s;
const root = path.resolve(testConfig.STORAGE_DIR);

beforeAll(async () => {
  await rm(root, { recursive: true, force: true });
  await s.open();
});
beforeEach(async () => {
  s.reset();
  await emptyTables(db);
});
afterAll(async () => {
  await s.close();
  await testDatabase().close();
  await rm(root, { recursive: true, force: true });
});

type Person = Awaited<ReturnType<typeof s.signIn>>;

/** A plain picture. `exif` adds metadata, including a location, as a phone camera would. */
async function picture(
  options: {
    width?: number;
    height?: number;
    exif?: boolean;
    format?: 'jpeg' | 'png' | 'webp';
  } = {},
) {
  const { width = 200, height = 100, exif = false, format = 'jpeg' } = options;
  let image = sharp({
    create: { width, height, channels: 3, background: { r: 200, g: 30, b: 30 } },
  });
  if (exif) {
    image = image.withMetadata({
      orientation: 6,
      exif: {
        IFD0: { Copyright: 'someone' },
        IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '37/1 18/1 0/1' },
      },
    });
  }
  return image[format]().toBuffer();
}

const keyOf = (url: string) => url.split('/photos/')[1]!;
const stored = (url: string) => path.join(root, keyOf(url));

/** Asks for an address, sends the bytes, and returns what to save. */
async function send(
  person: Person,
  bytes: Buffer,
  type = 'image/jpeg',
  kind: 'profile' | 'vehicle' = 'profile',
) {
  const made = await person.as('POST', '/uploads', {
    contentType: type,
    sizeBytes: bytes.length,
    kind,
  });
  expect(made.status, JSON.stringify(made.body)).toBe(200);
  const put = await fetch(made.body.uploadUrl, {
    method: 'PUT',
    headers: { 'content-type': type },
    body: new Uint8Array(bytes),
  });
  return { ...made.body, put } as { url: string; uploadUrl: string; put: Response };
}
const upload = async (person: Person, bytes?: Buffer, kind: 'profile' | 'vehicle' = 'profile') => {
  const sent = await send(person, bytes ?? (await picture()), 'image/jpeg', kind);
  expect(sent.put.status).toBe(200);
  return sent.url;
};

describe('asking for an address', () => {
  it('gives an address to send to and a permanent one to save', async () => {
    const rita = await s.signIn('Rita', 'Rider');
    const res = await rita.as('POST', '/uploads', { contentType: 'image/png', sizeBytes: 1000 });
    expect(res.status).toBe(200);
    expect(res.body.url).toMatch(/^\/photos\/[A-Za-z0-9_-]{32}\.jpg$/);
    expect(res.body.uploadUrl).toMatch(
      /^http:\/\/127\.0\.0\.1:\d+\/uploads\/[A-Za-z0-9_-]{32}\.jpg\?/,
    );
    expect(res.body.uploadUrl).not.toContain(res.body.url);
  });

  it('works without a Prime plan', async () => {
    const rita = await s.signIn('Rita', 'Rider', false);
    expect(
      (await rita.as('POST', '/uploads', { contentType: 'image/webp', sizeBytes: 10 })).status,
    ).toBe(200);
  });

  it('refuses other types, big files, bad input and no sign-in', async () => {
    const rita = await s.signIn('Rita', 'Rider');
    const gif = await rita.as('POST', '/uploads', { contentType: 'image/gif', sizeBytes: 10 });
    expect(gif.status).toBe(400);
    expect(gif.body.message).toBe('Choose a JPEG, PNG or WebP photo.');
    const big = await rita.as('POST', '/uploads', {
      contentType: 'image/jpeg',
      sizeBytes: 5242881,
    });
    expect(big.status).toBe(400);
    expect((await rita.as('POST', '/uploads', { contentType: 'image/jpeg' })).status).toBe(400);
    expect(
      (await s.call('POST', '/uploads', { contentType: 'image/jpeg', sizeBytes: 5 })).status,
    ).toBe(401);
  });

  it('limits how many addresses one person can ask for', async () => {
    const rita = await s.signIn('Rita', 'Rider');
    let last = 200;
    for (let i = 0; i < 31; i++) {
      last = (await rita.as('POST', '/uploads', { contentType: 'image/jpeg', sizeBytes: 5 }))
        .status;
    }
    expect(last).toBe(429);
  });
});

describe('sending the file', () => {
  it('cleans it: upright, smaller, no metadata or location', async () => {
    const rita = await s.signIn('Rita', 'Rider');
    const original = await picture({ width: 3000, height: 1500, exif: true });
    expect((await sharp(original).metadata()).exif).toBeDefined();
    const url = await upload(rita, original, 'vehicle');
    const meta = await sharp(stored(url)).metadata();
    expect(meta.format).toBe('jpeg');
    expect(meta.exif).toBeUndefined();
    expect(meta.orientation).toBeUndefined();
    // Orientation 6 turned it a quarter, and it was cut down to 1600 on the longest side.
    expect(Math.max(meta.width!, meta.height!)).toBe(1600);
    expect(meta.height! > meta.width!).toBe(true);
  });

  it('keeps a profile photo at 800 px and a car photo at 1600 px', async () => {
    const rita = await s.signIn('Rita', 'Rider');
    const big = await picture({ width: 3000, height: 2000 });
    const face = await sharp(stored(await upload(rita, big, 'profile'))).metadata();
    const car = await sharp(stored(await upload(rita, big, 'vehicle'))).metadata();
    expect([face.width, face.height]).toEqual([800, 533]);
    expect([car.width, car.height]).toEqual([1600, 1067]);
  });

  it('accepts a photo from a 48 megapixel camera', async () => {
    const rita = await s.signIn('Rita', 'Rider');
    const huge = await picture({ width: 8064, height: 6048 });
    const sent = await send(rita, huge);
    expect(sent.put.status).toBe(200);
    expect((await sharp(stored(sent.url)).metadata()).width).toBe(800);
  });

  it('accepts PNG and WebP and keeps them as JPEG', async () => {
    const rita = await s.signIn('Rita', 'Rider');
    for (const format of ['png', 'webp'] as const) {
      const sent = await send(rita, await picture({ format }), `image/${format}`);
      expect(sent.put.status).toBe(200);
      expect((await sharp(stored(sent.url)).metadata()).format).toBe('jpeg');
    }
  });

  it('refuses a file that is not a photo, whatever it says it is', async () => {
    const rita = await s.signIn('Rita', 'Rider');
    const sent = await send(rita, Buffer.from('<script>alert(1)</script>'));
    expect(sent.put.status).toBe(400);
    expect(((await sent.put.json()) as { message: string }).message).toMatch(
      /could not be read|Choose a JPEG/,
    );
    expect(existsSync(stored(sent.url))).toBe(false);
    const gif = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#fff' } })
      .gif()
      .toBuffer();
    expect((await send(rita, gif)).put.status).toBe(400);
  });

  it('refuses an empty file and one over 5 MB', async () => {
    const rita = await s.signIn('Rita', 'Rider');
    expect((await send(rita, Buffer.alloc(0))).put.status).toBe(400);
    // The phone said it was small; the bytes are not.
    const made = await rita.as('POST', '/uploads', { contentType: 'image/jpeg', sizeBytes: 5 });
    const big = await fetch(made.body.uploadUrl, {
      method: 'PUT',
      body: new Uint8Array(5 * 1024 * 1024 + 10),
    });
    expect(big.status).toBe(413);
  });

  it('accepts a file once, and only from a signed address', async () => {
    const rita = await s.signIn('Rita', 'Rider');
    const bytes = await picture();
    const sent = await send(rita, bytes);
    expect(sent.put.status).toBe(200);
    const again = await fetch(sent.uploadUrl, { method: 'PUT', body: new Uint8Array(bytes) });
    expect(again.status).toBe(409);
    const made = await rita.as('POST', '/uploads', { contentType: 'image/jpeg', sizeBytes: 5 });
    const forged = await fetch(`${made.body.uploadUrl.split('?')[0]}?exp=9999999999&sig=abc`, {
      method: 'PUT',
      body: new Uint8Array(bytes),
    });
    expect(forged.status).toBe(403);
    expect(
      (
        await fetch(made.body.uploadUrl.split('?')[0], {
          method: 'PUT',
          body: new Uint8Array(bytes),
        })
      ).status,
    ).toBe(403);
    // The same signature does not work for another name.
    const other = await rita.as('POST', '/uploads', { contentType: 'image/jpeg', sizeBytes: 5 });
    const query = made.body.uploadUrl.split('?')[1];
    const swapped = await fetch(`${other.body.uploadUrl.split('?')[0]}?${query}`, {
      method: 'PUT',
      body: new Uint8Array(bytes),
    });
    expect(swapped.status).toBe(403);
  });

  it('refuses an address that has expired', async () => {
    const rita = await s.signIn('Rita', 'Rider');
    const made = await rita.as('POST', '/uploads', { contentType: 'image/jpeg', sizeBytes: 5 });
    s.goto(60);
    const res = await fetch(made.body.uploadUrl, {
      method: 'PUT',
      body: new Uint8Array(await picture()),
    });
    expect(res.status).toBe(403);
  });
});

describe('a profile photo', () => {
  it('is saved, returned, and served from a permanent address', async () => {
    const rita = await s.signIn('Rita', 'Rider');
    const url = await upload(rita);
    const saved = await rita.as('PATCH', '/users/me', { photoUrl: url });
    expect(saved.status).toBe(200);
    expect(saved.body.photoUrl).toBe(url);
    expect((await rita.as('GET', '/users/me')).body.photoUrl).toBe(url);
    const res = await fetch(s.baseUrl() + url, { redirect: 'manual' });
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toMatch(/\/files\/.+\.jpg\?exp=\d+&sig=/);
    const file = await fetch(res.headers.get('location')!);
    expect(file.status).toBe(200);
    expect(file.headers.get('content-type')).toBe('image/jpeg');
  });

  it('is not served before it was sent, or under a made-up name', async () => {
    const rita = await s.signIn('Rita', 'Rider');
    const made = await rita.as('POST', '/uploads', { contentType: 'image/jpeg', sizeBytes: 5 });
    expect((await fetch(s.baseUrl() + made.body.url)).status).toBe(404);
    expect((await fetch(`${s.baseUrl()}/photos/${'a'.repeat(32)}.jpg`)).status).toBe(404);
    expect((await fetch(`${s.baseUrl()}/photos/..%2F..%2Fetc`)).status).toBe(404);
    expect((await fetch(`${s.baseUrl()}/files/${'a'.repeat(32)}.jpg?exp=1&sig=x`)).status).toBe(
      403,
    );
  });

  it('must be the person’s own, sent and not used before', async () => {
    const rita = await s.signIn('Rita', 'Rider');
    const dana = await s.signIn('Dana', 'Driver');
    const theirs = await upload(dana);
    expect((await rita.as('PATCH', '/users/me', { photoUrl: theirs })).status).toBe(400);
    const waiting = await rita.as('POST', '/uploads', { contentType: 'image/jpeg', sizeBytes: 5 });
    expect((await rita.as('PATCH', '/users/me', { photoUrl: waiting.body.url })).status).toBe(400);
    expect(
      (await rita.as('PATCH', '/users/me', { photoUrl: 'https://example.com/a.jpg' })).status,
    ).toBe(400);
    expect(
      (await rita.as('PATCH', '/users/me', { photoUrl: 'file:///private/photo.jpg' })).status,
    ).toBe(400);
    const mine = await upload(rita);
    expect((await rita.as('PATCH', '/users/me', { photoUrl: mine })).status).toBe(200);
    // Saving the same address again changes nothing.
    expect((await rita.as('PATCH', '/users/me', { photoUrl: mine })).status).toBe(200);
    // Nobody else can take it afterwards, even though it is now in use.
    expect((await dana.as('PATCH', '/users/me', { photoUrl: mine })).status).toBe(400);
    // Dana's own file is still unused and free to save.
    expect((await dana.as('PATCH', '/users/me', { photoUrl: theirs })).status).toBe(200);
  });

  it('cannot be a photo that was sent for a car, or the other way round', async () => {
    const dana = await s.signIn('Dana', 'Driver');
    const forCar = await upload(dana, undefined, 'vehicle');
    expect((await dana.as('PATCH', '/users/me', { photoUrl: forCar })).status).toBe(400);
    const forFace = await upload(dana, undefined, 'profile');
    const car = { vehicles: { car: { ...vehicle, photoUri: forFace }, bike: null } };
    expect((await dana.as('PATCH', '/users/me/details', car)).status).toBe(400);
    expect(
      (await dana.as('POST', '/uploads', { contentType: 'image/png', sizeBytes: 5, kind: 'x' }))
        .status,
    ).toBe(400);
  });

  it('can be sent in the same call as the name, and is untouched when not mentioned', async () => {
    const rita = await s.signIn('Rita', 'Rider');
    const url = await upload(rita);
    await rita.as('PATCH', '/users/me', { photoUrl: url, firstName: 'Rita' });
    await rita.as('PATCH', '/users/me', { lastName: 'Riders' });
    expect((await rita.as('GET', '/users/me')).body.photoUrl).toBe(url);
  });

  it('removes the old file when replaced, and the file when removed', async () => {
    const rita = await s.signIn('Rita', 'Rider');
    const first = await upload(rita);
    await rita.as('PATCH', '/users/me', { photoUrl: first });
    expect(existsSync(stored(first))).toBe(true);
    const second = await upload(rita);
    await rita.as('PATCH', '/users/me', { photoUrl: second });
    expect(existsSync(stored(first))).toBe(false);
    expect(existsSync(stored(second))).toBe(true);
    expect((await fetch(s.baseUrl() + first)).status).toBe(404);
    const cleared = await rita.as('PATCH', '/users/me', { photoUrl: '' });
    expect(cleared.body.photoUrl).toBeUndefined();
    expect(existsSync(stored(second))).toBe(false);
    expect(await db.select().from(uploads).where(eq(uploads.userId, rita.id))).toHaveLength(0);
  });

  it('is still there after signing out and in', async () => {
    const rita = await s.signIn('Rita', 'Rider');
    const url = await upload(rita);
    await rita.as('PATCH', '/users/me', { photoUrl: url });
    s.goto(10);
    await s.call('POST', '/auth/otp/send', { phone: rita.phone });
    const again = await s.call('POST', '/auth/otp/verify', { phone: rita.phone, code: '4321' });
    const token = again.body.token as string;
    const me = await s.call('GET', '/users/me', undefined, token);
    expect(me.status, JSON.stringify([again.status, again.body, me.body])).toBe(200);
    expect(me.body.photoUrl).toBe(url);
  });

  it('is removed with the account', async () => {
    const rita = await s.signIn('Rita', 'Rider');
    const profile = await upload(rita);
    await rita.as('PATCH', '/users/me', { photoUrl: profile });
    const unused = await upload(rita);
    expect((await rita.as('DELETE', '/users/me')).status).toBe(200);
    // Files go just after the account is saved as closed.
    await vi.waitFor(() => {
      expect(existsSync(stored(profile))).toBe(false);
      expect(existsSync(stored(unused))).toBe(false);
    });
    expect(await db.select().from(uploads).where(eq(uploads.userId, rita.id))).toHaveLength(0);
  });
});

describe('clean-up', () => {
  it('removes photos that were never saved after a day, and keeps the ones in use', async () => {
    const rita = await s.signIn('Rita', 'Rider');
    const used = await upload(rita);
    await rita.as('PATCH', '/users/me', { photoUrl: used });
    const sent = await upload(rita);
    const waiting = await rita.as('POST', '/uploads', { contentType: 'image/jpeg', sizeBytes: 5 });
    s.goto(23 * 60);
    expect((await s.job('clean-up')).photos).toBe(0);
    s.goto(25 * 60);
    expect((await s.job('clean-up')).photos).toBe(2);
    expect(existsSync(stored(sent))).toBe(false);
    expect(existsSync(stored(used))).toBe(true);
    expect(
      await db
        .select()
        .from(uploads)
        .where(eq(uploads.key, keyOf(waiting.body.url))),
    ).toHaveLength(0);
    // Running it again does nothing.
    expect((await s.job('clean-up')).photos).toBe(0);
  });
});

describe('a vehicle photo', () => {
  const withPhoto = (url?: string) => ({
    vehicles: { car: { ...vehicle, ...(url ? { photoUri: url } : {}) }, bike: null },
  });

  it('is saved with the vehicle and sent back with the details', async () => {
    const dana = await s.signIn('Dana', 'Driver');
    const url = await upload(dana, undefined, 'vehicle');
    expect((await dana.as('PATCH', '/users/me/details', withPhoto(url))).status).toBe(200);
    expect((await dana.as('GET', '/users/me')).body.details.vehicles.car.photoUri).toBe(url);
    // Saving the vehicle again with the same address keeps it.
    expect((await dana.as('PATCH', '/users/me/details', withPhoto(url))).status).toBe(200);
    expect(existsSync(stored(url))).toBe(true);
    // Sent without a photo, the vehicle has none, and the file goes.
    await dana.as('PATCH', '/users/me/details', withPhoto());
    expect((await dana.as('GET', '/users/me')).body.details.vehicles.car.photoUri).toBeUndefined();
    expect(existsSync(stored(url))).toBe(false);
  });

  it('goes with the vehicle when it is removed, and must be one’s own', async () => {
    const dana = await s.signIn('Dana', 'Driver');
    const rita = await s.signIn('Rita', 'Rider');
    const url = await upload(dana, undefined, 'vehicle');
    await dana.as('PATCH', '/users/me/details', withPhoto(url));
    await dana.as('PATCH', '/users/me/details', { vehicles: { car: null, bike: null } });
    expect(existsSync(stored(url))).toBe(false);
    const theirs = await upload(dana, undefined, 'vehicle');
    expect((await rita.as('PATCH', '/users/me/details', withPhoto(theirs))).status).toBe(400);
  });

  it('is shown to a confirmed rider only, and the profile photo shows on matches', async () => {
    const dana = await s.signIn('Dana', 'Driver');
    const rita = await s.rider();
    const car = await upload(dana, undefined, 'vehicle');
    const face = await upload(dana);
    await dana.as('PATCH', '/users/me/details', withPhoto(car));
    await dana.as('PATCH', '/users/me', { photoUrl: face });
    const offer = await s.post(dana, offerTrip());
    const seat = await s.post(rita, seatTrip());

    const found = await rita.as('GET', `/rides/${seat.id}/matches`);
    expect(found.body).toHaveLength(1);
    expect(found.body[0].photoUrl).toBe(face);
    expect(JSON.stringify(found.body)).not.toContain(keyOf(car));

    const sent = await rita.as('POST', '/ride-requests', { rideId: seat.id, matchId: offer.id });
    const waiting = await rita.as('GET', `/rides/${seat.id}/people`);
    expect(JSON.stringify(waiting.body)).not.toContain(keyOf(car));
    expect((await dana.as('POST', `/ride-requests/${sent.body.id}/accept`)).status).toBe(200);

    const people = await rita.as('GET', `/rides/${seat.id}/people`);
    expect(people.body[0].match.photoUrl).toBe(face);
    expect(people.body[0].vehicle.photoUrl).toBe(car);
    // A driver is never shown a rider's car, and has no photo of the rider's car to see.
    const riderView = await dana.as('GET', `/rides/${offer.id}/people`);
    expect(riderView.body[0].vehicle).toBeUndefined();
  });

  it('is hidden, with the profile photo, once either person blocks the other', async () => {
    const { dana, rita, seat } = await s.confirmed();
    const car = await upload(dana, undefined, 'vehicle');
    const face = await upload(dana);
    await dana.as('PATCH', '/users/me/details', withPhoto(car));
    await dana.as('PATCH', '/users/me', { photoUrl: face });
    const before = await rita.as('GET', `/rides/${seat.id}/people`);
    expect(before.body[0].vehicle.photoUrl).toBe(car);
    await rita.as('POST', '/blocks', { id: dana.id });
    const after = await rita.as('GET', `/rides/${seat.id}/people`);
    expect(JSON.stringify(after.body)).not.toContain('photoUrl');
    expect((await rita.as('GET', `/people/${dana.id}`)).status).toBe(404);
  });
});

describe('other people’s photos', () => {
  it('shows on a profile page and in chats', async () => {
    const { dana, rita, offer, seat } = await s.confirmed();
    const face = await upload(dana);
    await dana.as('PATCH', '/users/me', { photoUrl: face });
    expect((await rita.as('GET', `/people/${dana.id}`)).body.photoUrl).toBe(face);
    const chat = await rita.as('POST', '/conversations', { rideId: seat.id, matchId: offer.id });
    expect(chat.status).toBe(200);
    const list = await rita.as('GET', '/conversations');
    expect(list.body[0].photoUrl).toBe(face);
    // Someone without a photo has no field at all.
    const none = await dana.as('GET', '/conversations');
    expect(none.body[0]?.photoUrl).toBeUndefined();
  });
});

describe('the file store', () => {
  it('refuses to start in production', () => {
    expect(() => createLocalFiles({ ...testConfig, NODE_ENV: 'production' })).toThrow(/production/);
  });

  it('never builds a path from a bad name', async () => {
    const files = createLocalFiles(testConfig);
    await expect(files.put('../escape.jpg', Buffer.from('x'))).rejects.toThrow();
    await expect(files.remove('../../etc/passwd')).rejects.toThrow();
  });
});
