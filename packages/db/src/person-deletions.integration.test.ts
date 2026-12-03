import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDb } from './client'
import { migrateToLatest } from './migrate'
import { listPersonDeletions, recordPersonDeletion } from './person-deletions'
import { createProject } from './projects'

const url = process.env.DATABASE_URL
const org = '00000000-0000-4000-8000-0000000009d1'
const hash = 'a'.repeat(32)

describe.skipIf(!url)('person deletions (needs DATABASE_URL)', () => {
  const { db, pool } = createDb(url ?? '', { max: 2 })
  let product = ''

  beforeAll(async () => {
    await migrateToLatest(db)
    await db.deleteFrom('project').where('org_id', '=', org).execute()
    product = (await createProject(db, org, { name: 'Private Shop' })).id
  })
  afterAll(async () => {
    await db.deleteFrom('project').where('org_id', '=', org).execute()
    await pool.end()
  })

  it('keeps who asked, when and what was found, newest first, without the id', async () => {
    await recordPersonDeletion(db, {
      orgId: org,
      projectId: product,
      personHash: hash,
      requestedBy: 'Ana',
      rows: { events: 3, errors: 0 },
    })
    await recordPersonDeletion(db, {
      orgId: org,
      projectId: product,
      personHash: 'b'.repeat(32),
      requestedBy: 'Claude (approved by Ana)',
      rows: { events: 1 },
    })
    const list = await listPersonDeletions(db, org, product)
    expect(list.map((d) => d.requestedBy)).toEqual(['Claude (approved by Ana)', 'Ana'])
    expect(list[1]?.rows).toEqual({ events: 3, errors: 0 })
    expect(list[1]?.personHash).toBe(hash)
  })

  it('goes with the product', async () => {
    await db.deleteFrom('project').where('id', '=', product).execute()
    expect(await listPersonDeletions(db, org, product)).toEqual([])
  })
})
