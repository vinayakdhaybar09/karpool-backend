import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { commutes, sessions, users, vehicles, workEmails } from '../src/db/schema.ts';
import { createLocalMailer } from '../src/providers/mail/local.ts';
import { companyNameFrom } from '../src/modules/companies/domains.ts';
import { createLogger } from '../src/http/logging.ts';
import { emptyTables, serve, testConfig, testDatabase } from './helpers.ts';

const { orm: db } = testDatabase();
const CODE = '4321';
let time: number;
const now = () => new Date(time);
const mails: { to: string; text: string }[] = [];

let api: Awaited<ReturnType<typeof serve>>;
beforeAll(async () => {
  api = await serve({
    now,
    config: { ...testConfig, DEV_OTP_CODE: CODE },
    mailer: { send: async (mail) => void mails.push(mail) },
  });
});
beforeEach(async () => {
  time = Date.parse('2026-12-22T12:10:00Z');
  mails.length = 0;
  await emptyTables(db);
});
afterAll(async () => {
  await api.close();
  await testDatabase().close();
});

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

async function call(method: string, path: string, body?: object, token?: string) {
  const res = await api.request(path, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: (await res.json()) as Json };
}

let phones = 0;
async function signIn(phone = `+141555501${String(10 + phones++).padStart(2, '0')}`) {
  await call('POST', '/auth/otp/send', { phone });
  const { body } = await call('POST', '/auth/otp/verify', { phone, code: CODE });
  const token = body.token as string;
  return {
    phone,
    get: () => call('GET', '/users/me', undefined, token),
    profile: (change: object) => call('PATCH', '/users/me', change, token),
    details: (change: object) => call('PATCH', '/users/me/details', change, token),
    commute: (value: object) => call('POST', '/commutes', value, token),
    remove: () => call('DELETE', '/users/me', undefined, token),
    companies: (q: string) =>
      call('GET', `/companies?q=${encodeURIComponent(q)}`, undefined, token),
    sendEmail: (email: string) => call('POST', '/work-email/send-code', { email }, token),
    verifyEmail: (email: string, code = CODE) =>
      call('POST', '/work-email/verify', { email, code }, token),
  };
}

const profile = { firstName: 'Asha', lastName: 'Rao', gender: 'female', commuteRole: 'driver' };
const commute = {
  home: { id: 'h', name: 'Home', address: '1 A St', latitude: 37.77, longitude: -122.42 },
  office: { id: 'o', name: 'Office', address: '2 B St', latitude: 37.39, longitude: -122.08 },
  leaveHome: '08:30',
  leaveOffice: '17:45',
  days: ['mon', 'wed'],
  seats: 2,
  pricePerSeat: 650,
  timeZone: 'America/Los_Angeles',
};
const car = { model: 'Honda Civic', plate: '7abc123', state: 'ca', fuel: 'gas', color: 'blue' };
const contact = { name: 'Priya', phone: '+14155550199', relationship: 'sibling' };

describe('onboarding', () => {
  it('shows a commute only once it is finished, and returns everything', async () => {
    const me = await signIn();
    expect((await me.get()).body).toMatchObject({ firstName: '', companyName: null });
    await me.profile({ ...profile, inviteCode: 'KARP1234', photoUrl: 'file:///x.jpg' });
    expect((await me.get()).body.commute).toBeUndefined();
    await me.details({ vehicles: { car, bike: null } });
    expect((await me.commute(commute)).status).toBe(200);

    const { body } = await me.get();
    expect(body.commute).toMatchObject({ ...commute, morningOn: true, eveningOn: true });
    expect(body.details.vehicles.car).toMatchObject({ plate: '7ABC123', state: 'CA' });
    expect(body.photoUrl).toBeUndefined();
  });

  it('keeps fields that an update leaves out', async () => {
    const me = await signIn();
    await me.profile(profile);
    await me.commute({ ...commute, eveningOn: false });
    // JSON leaves undefined fields out.
    const without = { ...commute, seats: undefined, pricePerSeat: undefined };
    await me.commute({ ...without, leaveHome: '07:00' });
    expect((await me.get()).body.commute).toMatchObject({
      leaveHome: '07:00',
      seats: 2,
      pricePerSeat: 650,
      eveningOn: false,
    });
  });

  it('refuses a bad commute', async () => {
    const me = await signIn();
    const refused = async (change: object) =>
      expect((await me.commute({ ...commute, ...change })).status).toBe(400);
    await refused({ office: { ...commute.home, id: 'o', latitude: 37.7701 } });
    await refused({ leaveHome: '25:00' });
    await refused({ days: [] });
    await refused({ timeZone: 'Mars/Base' });
    await refused({ timeZone: '+05:30' });
    await refused({ seats: 5 });
  });
});

describe('details', () => {
  it('changes only what was sent; null removes a vehicle or the contact', async () => {
    const me = await signIn();
    await me.details({ designation: 'Engineer', skills: ['Design'], showPhone: true });
    await me.details({ vehicles: { car, bike: { ...car, plate: '9XY' } } });
    await me.details({ emergencyContact: contact });
    await me.details({ linkedin: 'linkedin.com/in/asha' });
    let { details } = (await me.get()).body;
    expect(details).toMatchObject({
      designation: 'Engineer',
      skills: ['Design'],
      showPhone: true,
      linkedin: 'linkedin.com/in/asha',
      emergencyContact: contact,
    });
    expect(details.vehicles.bike.plate).toBe('9XY');

    await me.details({ vehicles: { car, bike: null }, emergencyContact: null });
    ({ details } = (await me.get()).body);
    expect(details).toMatchObject({ designation: 'Engineer', emergencyContact: null });
    expect(details.vehicles).toMatchObject({ bike: null, car: { model: 'Honda Civic' } });
  });

  it('refuses unknown values and anyone under 18', async () => {
    const me = await signIn();
    expect((await me.details({ skills: ['Juggling'] })).status).toBe(400);
    expect(
      (await me.details({ vehicles: { car: { ...car, state: 'ZZ' }, bike: null } })).status,
    ).toBe(400);
    expect((await me.details({ birthDate: '2008-12-23' })).body.message).toMatch(/18 or older/);
    expect((await me.details({ birthDate: '2008-12-22' })).status).toBe(200);
    expect((await me.details({ birthDate: '' })).status).toBe(200);
    expect((await me.get()).body.details.birthDate).toBe('');
  });
});

describe('work email', () => {
  it('verifies, finds the company from the domain and shares it between colleagues', async () => {
    const asha = await signIn();
    expect((await asha.sendEmail(' Asha@Acme-Labs.com ')).body).toEqual({ resendInSeconds: 30 });
    expect(mails).toEqual([expect.objectContaining({ to: 'asha@acme-labs.com' })]);
    expect((await asha.verifyEmail('asha@acme-labs.com', '0000')).status).toBe(400);
    expect((await asha.verifyEmail('asha@acme-labs.com')).body).toEqual({
      verified: true,
      companyName: 'Acme Labs',
    });
    const ben = await signIn();
    await ben.sendEmail('ben@acme-labs.com');
    await ben.verifyEmail('ben@acme-labs.com');
    expect((await ben.companies('acme')).body).toHaveLength(1);
    expect((await ben.get()).body.companyId).toBe((await asha.get()).body.companyId);
    expect((await asha.get()).body.workEmailVerified).toBe(true);
  });

  it('refuses personal addresses', async () => {
    const me = await signIn();
    const res = await me.sendEmail('someone@Gmail.com');
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/work email/);
    expect(mails).toHaveLength(0);
  });

  it('keeps the tick for the same company and removes it for another', async () => {
    const me = await signIn();
    await me.sendEmail('me@acme.com');
    await me.verifyEmail('me@acme.com');
    // What the app sends when it finishes onboarding.
    await me.profile({ ...profile, companyId: null, companyName: 'acme' });
    expect((await me.get()).body).toMatchObject({ workEmailVerified: true, companyName: 'Acme' });
    await me.profile({ firstName: 'Ash' });
    expect((await me.get()).body.workEmailVerified).toBe(true);
    await me.profile({ companyId: null, companyName: 'Other Co' });
    expect((await me.get()).body).toMatchObject({
      workEmailVerified: false,
      companyName: 'Other Co',
      companyId: null,
    });
    expect(await db.select().from(workEmails)).toHaveLength(0);
  });

  it('lets one address belong to one person', async () => {
    const first = await signIn();
    await first.sendEmail('team@acme.com');
    await first.verifyEmail('team@acme.com');
    const second = await signIn();
    await second.sendEmail('team2@acme.com');
    time += 31_000;
    await second.sendEmail('team@acme.com');
    expect((await second.verifyEmail('team@acme.com')).status).toBe(409);
  });

  it("does not let one person's code work for another", async () => {
    const first = await signIn();
    const second = await signIn();
    await first.sendEmail('x@acme.com');
    expect((await second.verifyEmail('x@acme.com')).status).toBe(400);
  });

  it('limits how many codes are sent', async () => {
    const me = await signIn();
    for (let i = 0; i < 5; i += 1) {
      expect((await me.sendEmail(`a${i}@acme.com`)).status).toBe(200);
    }
    expect((await me.sendEmail('a6@acme.com')).status).toBe(429);
  });

  it('names a company from its domain', () => {
    expect(companyNameFrom('acme.com')).toBe('Acme');
    expect(companyNameFrom('mail.big-co.co.uk')).toBe('Big Co');
    expect(companyNameFrom('cs.stanford.edu')).toBe('Stanford');
  });

  it('prints no address in the log, and has no local mailer in production', async () => {
    const lines: string[] = [];
    const logger = createLogger('info', { write: (line: string) => void lines.push(line) });
    await createLocalMailer(logger, { NODE_ENV: 'development' }).send({
      to: 'asha@acme.com',
      subject: 's',
      text: '1234',
    });
    expect(lines.join('')).toContain('1234');
    expect(lines.join('')).not.toContain('asha');
    expect(() => createLocalMailer(logger, { NODE_ENV: 'production' })).toThrow(/production/);
  });
});

describe('privacy', () => {
  it('never shows one person anything of another', async () => {
    const asha = await signIn();
    await asha.profile(profile);
    await asha.details({ birthDate: '1990-07-04', emergencyContact: contact });
    await asha.sendEmail('asha@secretco.com');
    await asha.verifyEmail('asha@secretco.com');
    const ben = await signIn();
    const seen = JSON.stringify([(await ben.get()).body, (await ben.companies('')).body]);
    for (const secret of ['1990-07-04', 'Priya', '5550199', 'asha@', 'Asha']) {
      expect(seen).not.toContain(secret);
    }
  });

  it("never returns a work email, even to its owner's profile", async () => {
    const me = await signIn();
    await me.sendEmail('me@acme.com');
    await me.verifyEmail('me@acme.com');
    expect(JSON.stringify((await me.get()).body)).not.toContain('me@acme.com');
  });

  it('needs a signed-in person', async () => {
    for (const [method, path] of [
      ['PATCH', '/users/me'],
      ['PATCH', '/users/me/details'],
      ['DELETE', '/users/me'],
      ['POST', '/commutes'],
      ['GET', '/companies'],
      ['POST', '/work-email/send-code'],
      ['POST', '/work-email/verify'],
    ]) {
      expect((await call(method!, path!)).status, `${method} ${path}`).toBe(401);
    }
  });
});

describe('deleting the account', () => {
  it('removes personal data, ends sessions and frees the number', async () => {
    const me = await signIn('+14155550177');
    await me.profile(profile);
    await me.details({ vehicles: { car, bike: null } });
    await me.commute(commute);
    await me.sendEmail('me@acme.com');
    await me.verifyEmail('me@acme.com');
    expect((await me.remove()).status).toBe(200);
    expect((await me.get()).status).toBe(401);

    expect(await db.select().from(vehicles)).toHaveLength(0);
    expect(await db.select().from(commutes)).toHaveLength(0);
    expect(await db.select().from(workEmails)).toHaveLength(0);
    const [row] = await db.select().from(users);
    expect(row).toMatchObject({ phone: null, firstName: 'Deleted', companyName: null });
    const open = await db.select().from(sessions).where(eq(sessions.userId, row!.id));
    expect(open.every((s) => s.revokedAt)).toBe(true);

    time += 31_000;
    const again = await signIn('+14155550177');
    expect((await again.get()).body).toMatchObject({ firstName: '', workEmailVerified: false });
    expect(await db.select().from(users)).toHaveLength(2);
  });
});
