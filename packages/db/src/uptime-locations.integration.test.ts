import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDb } from './client'
import { migrateToLatest } from './migrate'
import {
  createUptimeLocation,
  deleteUptimeLocation,
  findUptimeLocation,
  listUptimeLocations,
  renameUptimeLocation,
} from './uptime-locations'

const url = process.env.DATABASE_URL

describe.skipIf(!url)('uptime locations (needs DATABASE_URL)', () => {
  const { db, pool } = createDb(url ?? '', { max: 2 })
  beforeAll(() => migrateToLatest(db))
  afterAll(() => pool.end())

  it('finds a probe by its token, which is never stored', async () => {
    const { id, token } = await createUptimeLocation(db, '  Frankfurt  ', null)
    expect(token).toMatch(/^opb_[A-Za-z0-9_-]{32}$/)
    expect(await findUptimeLocation(db, token)).toEqual({ id })
    // Change the last character to one it is not, or the token stays the same.
    const other = token.endsWith('x') ? 'y' : 'x'
    expect(await findUptimeLocation(db, `${token.slice(0, -1)}${other}`)).toBeUndefined()
    const row = await db
      .selectFrom('uptime_location')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirstOrThrow()
    expect(row.token_hash).not.toContain(token.slice(4))
    expect(row.prefix).toBe(token.slice(0, 8))

    const listed = (await listUptimeLocations(db)).find((l) => l.id === id)
    expect(listed?.name).toBe('Frankfurt')
    expect(await renameUptimeLocation(db, id, 'São Paulo')).toBe(true)
    expect((await listUptimeLocations(db)).find((l) => l.id === id)?.name).toBe('São Paulo')

    expect(await deleteUptimeLocation(db, id)).toBe(true)
    expect(await findUptimeLocation(db, token)).toBeUndefined()
    expect(await deleteUptimeLocation(db, id)).toBe(false)
  })
})
