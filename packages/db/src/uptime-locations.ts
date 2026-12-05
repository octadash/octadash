import { createHash, randomBytes } from 'node:crypto'
import { uuidv7 } from '@octadash/core'
import type { Db } from './client'

export const PROBE_TOKEN_PREFIX = 'opb_'
/** What a probe token looks like, checked before any database read. */
export const PROBE_TOKEN = /^opb_[A-Za-z0-9_-]{32}$/

export function hashProbeToken(token: string) {
  return createHash('sha256').update(`octadash:probe:${token}`).digest('hex')
}

export interface UptimeLocation {
  id: string
  name: string
  prefix: string
  createdAt: Date
}

/** Every other place that checks the monitors, oldest first. */
export async function listUptimeLocations(db: Db): Promise<UptimeLocation[]> {
  const rows = await db
    .selectFrom('uptime_location')
    .select(['id', 'name', 'prefix', 'created_at'])
    .orderBy('created_at')
    .execute()
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    prefix: row.prefix,
    createdAt: row.created_at,
  }))
}

/** Adds a place and returns its token: shown once, stored only as a hash. */
export async function createUptimeLocation(
  db: Db,
  name: string,
  createdBy: string | null,
): Promise<{ id: string; token: string }> {
  const id = uuidv7()
  const token = `${PROBE_TOKEN_PREFIX}${randomBytes(24).toString('base64url')}`
  await db
    .insertInto('uptime_location')
    .values({
      id,
      name: name.trim().slice(0, 60) || 'Probe',
      token_hash: hashProbeToken(token),
      prefix: token.slice(0, PROBE_TOKEN_PREFIX.length + 4),
      created_by: createdBy,
    })
    .execute()
  return { id, token }
}

export async function renameUptimeLocation(db: Db, id: string, name: string): Promise<boolean> {
  const result = await db
    .updateTable('uptime_location')
    .set({ name: name.trim().slice(0, 60) })
    .where('id', '=', id)
    .executeTakeFirst()
  return result.numUpdatedRows > 0n
}

/** The probe stops at once in the panel and within a minute at the ingest (its cache). */
export async function deleteUptimeLocation(db: Db, id: string): Promise<boolean> {
  const result = await db.deleteFrom('uptime_location').where('id', '=', id).executeTakeFirst()
  return result.numDeletedRows > 0n
}

/** The place a probe token belongs to. Only the ingest calls this, behind a cache. */
export async function findUptimeLocation(
  db: Db,
  token: string,
): Promise<{ id: string } | undefined> {
  if (!PROBE_TOKEN.test(token)) return undefined
  return db
    .selectFrom('uptime_location')
    .select('id')
    .where('token_hash', '=', hashProbeToken(token))
    .executeTakeFirst()
}
