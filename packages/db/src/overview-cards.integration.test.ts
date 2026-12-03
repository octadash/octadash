import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDb } from './client'
import { migrateToLatest } from './migrate'
import { getOverviewCards, setOverviewCards } from './overview-cards'

const url = process.env.DATABASE_URL
const org = '00000000-0000-4000-8000-0000000000c4'
const ana = '00000000-0000-4000-8000-0000000000a1'
const bia = '00000000-0000-4000-8000-0000000000b2'

describe.skipIf(!url)('overview cards (needs DATABASE_URL)', () => {
  const { db, pool } = createDb(url ?? '', { max: 2 })
  const clean = () => db.deleteFrom('overview_cards').where('org_id', '=', org).execute()

  beforeAll(async () => {
    await migrateToLatest(db)
    await clean()
  })
  afterAll(async () => {
    await clean()
    await pool.end()
  })

  it('keeps each person their own cards, in order, and goes back to all', async () => {
    expect(await getOverviewCards(db, org, ana)).toBeNull()
    await setOverviewCards(db, org, ana, ['mrr', 'uptime'])
    await setOverviewCards(db, org, bia, ['visitors'])
    expect(await getOverviewCards(db, org, ana)).toEqual(['mrr', 'uptime'])
    await setOverviewCards(db, org, ana, ['result', 'mrr', 'errors'])
    expect(await getOverviewCards(db, org, ana)).toEqual(['result', 'mrr', 'errors'])
    expect(await getOverviewCards(db, org, bia)).toEqual(['visitors'])
    await setOverviewCards(db, org, ana, null)
    expect(await getOverviewCards(db, org, ana)).toBeNull()
    expect(await getOverviewCards(db, org, bia)).toEqual(['visitors'])
  })
})
