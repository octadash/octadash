import { createDb } from '@octadash/db'
import { describe, expect, it } from 'vitest'
import { migrateAll } from './migrate'

const url = process.env.DATABASE_URL

describe.skipIf(!url)('migrateAll (needs DATABASE_URL)', () => {
  // Web, ingest and worker all migrate as they start. On a new install they
  // meet an empty database at the same moment.
  it('three processes migrating an empty database at once all succeed', async () => {
    const name = `octadash_migrate_race_${process.pid}`
    const admin = createDb(url ?? '', { max: 1 })
    await admin.pool.query(`drop database if exists ${name}`)
    await admin.pool.query(`create database ${name}`)
    const target = new URL(url ?? '')
    target.pathname = `/${name}`
    const roles = [1, 2, 3].map(() => createDb(target.toString(), { max: 2 }))
    try {
      const results = await Promise.all(roles.map(({ db, pool }) => migrateAll(db, pool)))
      for (const { error } of results) expect(error).toBeUndefined()
      const [first] = roles
      const { rows } = await (first?.pool ?? admin.pool).query<{ n: number }>(
        'select count(*)::int as n from octadash_migration',
      )
      expect(rows[0]?.n).toBeGreaterThan(0)
    } finally {
      await Promise.all(roles.map(({ db }) => db.destroy()))
      await admin.pool.query(`drop database if exists ${name}`)
      await admin.db.destroy()
    }
  }, 60_000)
})
