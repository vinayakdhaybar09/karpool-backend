import { drizzle, type NodePgQueryResultHKT } from 'drizzle-orm/node-postgres';
import type { PgDatabase } from 'drizzle-orm/pg-core';
import pg from 'pg';

export type Database = ReturnType<typeof createDatabase>;
/** The pool or an open transaction: repositories work with either. */
export type Orm = PgDatabase<NodePgQueryResultHKT, Record<string, never>>;

export function createDatabase(url: string, onError: (error: Error) => void = () => {}) {
  const pool = new pg.Pool({
    connectionString: url,
    // Neon can take a few seconds to wake.
    connectionTimeoutMillis: 10_000,
    idleTimeoutMillis: 30_000,
    max: 10,
  });
  // Without a listener, a dropped idle connection ends the process.
  pool.on('error', onError);
  return {
    orm: drizzle(pool),
    ping: async () => {
      await pool.query('select 1');
    },
    close: () => pool.end(),
  };
}
