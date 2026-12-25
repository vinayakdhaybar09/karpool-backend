import { inArray } from 'drizzle-orm';
import type { Orm } from './client.ts';
import { withAfterCommit } from './after-commit.ts';
import { rides } from './schema.ts';

export type RideRow = typeof rides.$inferSelect;

/** Postgres gave up one of two transactions that wanted the same rows. Safe to run again. */
export function isDeadlock(error: unknown): boolean {
  const code = (e: unknown) => (e as { code?: string } | undefined)?.code;
  return ['40P01', '40001'].includes(
    code(error) ?? code((error as Error | undefined)?.cause) ?? '',
  );
}

/**
 * Runs a transaction again, up to twice, if Postgres chose it as the loser of a deadlock.
 * Anything queued with `afterCommit` runs once, after the transaction that succeeded.
 */
export async function transact<T>(db: Orm, run: (tx: Orm) => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await withAfterCommit(() => db.transaction(run));
    } catch (error) {
      if (attempt < 2 && isDeadlock(error)) continue;
      throw error;
    }
  }
}

/**
 * Locks rides, always in id order, so two people acting on the same pair of rides at once
 * wait for each other instead of both winning.
 *
 * "No key update", not "update": storing a notification checks the ride it points to, and that
 * check must not wait for a ride someone else has locked, or two accepts can wait for each other.
 */
export async function lockRides(tx: Orm, ids: string[]): Promise<Map<string, RideRow>> {
  if (!ids.length) return new Map();
  const rows = await tx
    .select()
    .from(rides)
    .where(inArray(rides.id, [...new Set(ids)]))
    .orderBy(rides.id)
    .for('no key update');
  return new Map(rows.map((r) => [r.id, r]));
}
