import { afterAll, describe, expect, it, vi } from 'vitest';
import { createLogger } from '../src/http/logging.ts';
import { JOB_NAMES, SCHEDULE, type Jobs } from '../src/jobs/index.ts';
import { startWorker } from '../src/worker.ts';
import { testDatabaseUrl } from './database-url.ts';
import { testDatabase } from './helpers.ts';

vi.setConfig({ testTimeout: 60_000 });

afterAll(async () => {
  await testDatabase().close();
});

describe('the job worker', () => {
  it('schedules every job, and runs one when asked', async () => {
    const calls: string[] = [];
    const jobs = Object.fromEntries(
      JOB_NAMES.map((name) => [
        name,
        async () => {
          calls.push(name);
          return { done: 1 };
        },
      ]),
    ) as unknown as Jobs;
    const worker = await startWorker({
      jobs,
      connectionString: testDatabaseUrl(),
      logger: createLogger('silent'),
      pollSeconds: 1,
    });
    try {
      const schedules = await worker.boss.getSchedules();
      expect(schedules.map((x) => x.name).sort()).toEqual([...JOB_NAMES].sort());
      for (const name of JOB_NAMES) {
        expect(schedules.find((x) => x.name === name)!.cron).toBe(SCHEDULE[name]);
      }
      // Starting it again (a second server) changes nothing.
      await worker.boss.schedule('clean-up', SCHEDULE['clean-up'], null, { tz: 'UTC' });
      expect((await worker.boss.getSchedules()).length).toBe(JOB_NAMES.length);

      await worker.boss.send('close-rides');
      await vi.waitFor(() => expect(calls).toContain('close-rides'), {
        timeout: 20_000,
        interval: 250,
      });
    } finally {
      await worker.stop();
    }
  });
});
