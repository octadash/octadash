import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { chartInputOf } from './chart-rules'
import { createDb } from './client'
import { migrateToLatest } from './migrate'
import { createProject } from './projects'
import {
  createChart,
  deleteChart,
  getChart,
  listCharts,
  MAX_CHARTS,
  moveChart,
  updateChart,
} from './saved-charts'

const url = process.env.DATABASE_URL
const org = '00000000-0000-4000-8000-0000000000c7'

describe.skipIf(!url)('saved charts (needs DATABASE_URL)', () => {
  const { db, pool } = createDb(url ?? '', { max: 2 })
  const clean = async () => {
    await db.deleteFrom('saved_chart').where('org_id', '=', org).execute()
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

  it('keeps charts per product, in order, moves, changes and deletes them', async () => {
    const shop = await createProject(db, org, { name: 'Shop' })
    const blog = await createProject(db, org, { name: 'Blog' })
    const input = (name: string, extra: Record<string, unknown> = {}) =>
      chartInputOf({ name, source: 'event', subject: 'purchase', ...extra })
    const a = await createChart(db, org, shop.id, input('A'), 'Dana')
    const b = await createChart(db, org, shop.id, input('B', { onOverview: true }), 'Dana')
    await createChart(db, org, blog.id, input('C', { onTv: true }), 'Dana')
    expect(a && b).toBeTruthy()

    expect((await listCharts(db, org, [shop.id])).map((c) => c.name)).toEqual(['A', 'B'])
    expect(
      (await listCharts(db, org, [shop.id, blog.id], { overview: true })).map((c) => c.name),
    ).toEqual(['B'])
    expect(
      (await listCharts(db, org, [shop.id, blog.id], { tv: true })).map((c) => c.name),
    ).toEqual(['C'])

    expect(await moveChart(db, org, b?.id ?? '', 'up')).toBe(true)
    expect(await moveChart(db, org, b?.id ?? '', 'up')).toBe(false)
    expect((await listCharts(db, org, [shop.id])).map((c) => c.name)).toEqual(['B', 'A'])

    const changed = await updateChart(
      db,
      org,
      a?.id ?? '',
      input('A2', {
        measure: 'sum',
        property: 'amount',
        filters: [{ property: 'plan', op: 'is', value: 'pro' }],
        display: 'number',
      }),
    )
    expect(changed).toMatchObject({
      name: 'A2',
      measure: 'sum',
      property: 'amount',
      display: 'number',
    })
    expect((await getChart(db, org, a?.id ?? ''))?.filters).toEqual([
      { property: 'plan', op: 'is', value: 'pro' },
    ])

    expect(await deleteChart(db, org, a?.id ?? '')).toBe(true)
    expect(await getChart(db, org, a?.id ?? '')).toBeNull()
  })

  it('stops at the most a product keeps', async () => {
    const many = await createProject(db, org, { name: 'Many' })
    for (let i = 0; i < MAX_CHARTS; i += 1) {
      await createChart(db, org, many.id, chartInputOf({ name: `c${i}`, subject: 'x' }), 'Dana')
    }
    expect(
      await createChart(db, org, many.id, chartInputOf({ name: 'one more', subject: 'x' }), 'Dana'),
    ).toBeNull()
  })
})
