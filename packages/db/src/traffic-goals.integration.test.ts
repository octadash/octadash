import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDb } from './client'
import { migrateToLatest } from './migrate'
import { createProject } from './projects'
import { checkGoal, deleteGoal, getGoal, listGoals, MAX_GOALS, saveGoal } from './traffic-goals'

const url = process.env.DATABASE_URL
const org = '00000000-0000-4000-8000-0000000000c8'

describe('goal rules', () => {
  it('needs a name, a kind and something to match', () => {
    expect(checkGoal({ name: 'Bought', kind: 'page', match: '/thanks' })).toBeNull()
    expect(checkGoal({ name: ' ', kind: 'page', match: '/thanks' })).toBe('name')
    expect(checkGoal({ name: 'All', kind: 'page', match: '**' })).toBe('match')
    expect(checkGoal({ name: 'Odd', kind: 'click' as 'page', match: 'x' })).toBe('kind')
  })
})

describe.skipIf(!url)('traffic goals (needs DATABASE_URL)', () => {
  const { db, pool } = createDb(url ?? '', { max: 2 })
  const clean = async () => {
    await db.deleteFrom('traffic_goal').where('org_id', '=', org).execute()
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

  it('keeps goals per product, once per page or event, up to the limit', async () => {
    const shop = await createProject(db, org, { name: 'Shop' })
    const blog = await createProject(db, org, { name: 'Blog' })
    const bought = await saveGoal(
      db,
      org,
      shop.id,
      { name: 'Bought', kind: 'page', match: '/thanks' },
      'Dana',
    )
    if (!bought || typeof bought === 'string') throw new Error('not saved')
    expect(
      await saveGoal(db, org, shop.id, { name: 'Again', kind: 'page', match: '/thanks' }, 'Dana'),
    ).toBe('taken')
    await saveGoal(
      db,
      org,
      blog.id,
      { name: 'Signed up', kind: 'event', match: 'signed_up' },
      'Dana',
    )
    expect((await listGoals(db, org, [shop.id])).map((g) => g.name)).toEqual(['Bought'])
    expect(await listGoals(db, org, null)).toHaveLength(2)

    const renamed = await saveGoal(
      db,
      org,
      shop.id,
      { name: 'Paid', kind: 'page', match: '/thanks' },
      'Dana',
      bought.id,
    )
    expect(renamed).toMatchObject({ name: 'Paid' })
    expect(await getGoal(db, crypto.randomUUID(), bought.id)).toBeNull()

    for (let i = 1; i < MAX_GOALS; i++) {
      await saveGoal(db, org, shop.id, { name: `G${i}`, kind: 'event', match: `e${i}` }, 'Dana')
    }
    expect(
      await saveGoal(db, org, shop.id, { name: 'One more', kind: 'event', match: 'x' }, 'Dana'),
    ).toBe('full')
    expect(await deleteGoal(db, org, bought.id)).toBe(true)
    expect(await getGoal(db, org, bought.id)).toBeNull()
  })
})
