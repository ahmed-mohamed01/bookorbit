import type { Pool, PoolConfig } from 'pg';

import { createPostgresClientConfig } from '../db/postgres-connection-config';

export const REPLAY_DATABASE = 'bookorbit_discover_replay';
const REPLAY_PORT = 5432;
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);

/** Read-only settings for the test copy. Throws for any other database, before anything connects. */
export function replayPoolConfig(databaseUrl: string | undefined): PoolConfig {
  if (!databaseUrl) throw new Error('Set DATABASE_URL.');
  const config = createPostgresClientConfig(databaseUrl);
  const { host, database } = config;
  // An address without a port is refused too: the driver would take PGPORT.
  if (!host || !LOCAL_HOSTS.has(host.replace(/^\[|\]$/g, '')) || Number(config.port) !== REPLAY_PORT || database !== REPLAY_DATABASE) {
    throw new Error(`This script reads only the test copy: ${REPLAY_DATABASE} on localhost:${REPLAY_PORT}.`);
  }
  return { ...config, max: 2, options: '-c default_transaction_read_only=on' };
}

/** The same check on what answered. */
export async function assertReplayDatabase(pool: Pick<Pool, 'query'>): Promise<void> {
  const { rows } = await pool.query<{ name: string; read_only: string }>(
    `select current_database() as name, current_setting('transaction_read_only') as read_only`,
  );
  if (rows[0]?.name !== REPLAY_DATABASE || rows[0].read_only !== 'on') throw new Error(`Not connected read-only to ${REPLAY_DATABASE}.`);
}
