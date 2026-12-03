import { type AnyDb, migrateToLatest, withAdvisoryLock } from '@octadash/db'
import { getMigrations } from 'better-auth/db/migration'
import type pg from 'pg'
import { buildAuthOptions } from './options'

/**
 * Applies Better Auth's schema (accounts, sessions, organizations), then
 * Octadash's own migrations. Auth first: Octadash tables refer to organizations.
 * Under a Postgres advisory lock: web, ingest and worker start together and
 * all migrate, and Better Auth has no lock of its own, so on an empty database
 * two of them would create the same table and one would fail.
 */
export function migrateAll(db: AnyDb, pool: pg.Pool) {
  return withAdvisoryLock(pool, 'octadash_postgres_migrate', () => migrate(db, pool))
}

async function migrate(db: AnyDb, pool: pg.Pool) {
  const options = buildAuthOptions({
    pool,
    // Not used to build the schema; Better Auth only needs a value.
    secret: process.env.OCTADASH_SECRET ?? 'migration-only-secret-not-used-for-signing',
    baseURL: process.env.OCTADASH_URL ?? 'http://localhost:3000',
  })
  const { runMigrations } = await getMigrations(options)
  await runMigrations()
  return migrateToLatest(db)
}
