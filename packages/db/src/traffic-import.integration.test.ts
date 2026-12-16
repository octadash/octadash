import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDb } from './client'
import { migrateToLatest } from './migrate'
import { createProject } from './projects'
import { hasTrafficImports, listTrafficImports, saveTrafficImport } from './traffic-import'

const url = process.env.DATABASE_URL
const org = '00000000-0000-4000-8000-0000000000c9'

describe.skipIf(!url)('traffic imports (needs DATABASE_URL)', () => {
  const { db, pool } = createDb(url ?? '', { max: 2 })
  const clean = async () => {
    await db.deleteFrom('traffic_import').where('org_id', '=', org).execute()
    await db.deleteFrom('project').where('org_id', '=', org).execute()
  }

  beforeAll(async () => {
    await migrateToLatest(db)
    await clean()
  })
  afterAll(async () => {
    await clean()
    await pool.end()
  })

  it('tells whether a period has imported days, so other pages skip the imported rows', async () => {
    const shop = await createProject(db, org, { name: 'Shop' })
    const blog = await createProject(db, org, { name: 'Blog' })
    await saveTrafficImport(db, {
      orgId: org,
      projectId: shop.id,
      tool: 'plausible',
      fileName: 'shop.zip',
      firstDay: '2026-01-01',
      lastDay: '2026-03-31',
      pageviews: 10,
      visitors: 5,
      createdBy: 'Dana',
    })
    expect(await listTrafficImports(db, org, [shop.id])).toHaveLength(1)
    const at = (day: string) => new Date(`${day}T12:00:00Z`)
    expect(await hasTrafficImports(db, org, [shop.id], at('2026-03-20'), at('2026-04-20'))).toBe(
      true,
    )
    expect(await hasTrafficImports(db, org, null, at('2025-12-01'), at('2026-01-01'))).toBe(true)
    expect(await hasTrafficImports(db, org, [shop.id], at('2026-04-10'), at('2026-05-10'))).toBe(
      false,
    )
    expect(await hasTrafficImports(db, org, [blog.id], at('2026-01-01'), at('2026-12-01'))).toBe(
      false,
    )
    expect(await hasTrafficImports(db, org, [], at('2026-01-01'), at('2026-12-01'))).toBe(false)
  })
})
