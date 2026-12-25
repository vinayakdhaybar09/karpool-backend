import type { Orm } from '../db/client.ts';
import type { MatchAlerts } from '../modules/matching/alerts.ts';
import type { DailyRides } from '../modules/rides/daily.ts';
import type { TripService } from '../modules/requests/trips.ts';
import type { UploadService } from '../modules/uploads/service.ts';
import { cleanUp } from './clean-up.ts';

/** How often each job runs (cron, in UTC). Every job is safe to run twice, and while another copy runs. */
export const SCHEDULE = {
  'post-commutes': '5 * * * *',
  'close-rides': '* * * * *',
  reminders: '* * * * *',
  'match-alerts': '*/5 * * * *',
  'clean-up': '30 3 * * *',
} as const;

export type JobName = keyof typeof SCHEDULE;
export const JOB_NAMES = Object.keys(SCHEDULE) as JobName[];
export type Jobs = Record<JobName, () => Promise<Record<string, number>>>;

export interface JobDependencies {
  db: Orm;
  daily: DailyRides;
  trips: TripService;
  alerts: MatchAlerts;
  uploads: Pick<UploadService, 'removeUnused'>;
  now: () => Date;
}

/** Each job takes no input and says in numbers what it did, so a log line or a test can check it. */
export function createJobs({ db, daily, trips, alerts, uploads, now }: JobDependencies): Jobs {
  return {
    'post-commutes': () => daily.syncEveryone(),
    'close-rides': async () => ({ closed: await trips.settle() }),
    reminders: async () => ({ sent: await trips.remind() }),
    'match-alerts': async () => ({ sent: await alerts.run() }),
    'clean-up': () => cleanUp(db, now(), uploads),
  };
}
