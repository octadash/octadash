import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDb } from './client'
import { migrateToLatest } from './migrate'
import { getOrganizationSettings, getRequireTwoFactor, setRequireTwoFactor } from './organization'

const url = process.env.DATABASE_URL
const org = '00000000-0000-4000-8000-0000000000e1'

describe.skipIf(!url)('require two-step sign-in (needs DATABASE_URL)', () => {
  const { db, pool } = createDb(url ?? '', { max: 2 })
  const clear = () => db.deleteFrom('organization_settings').where('org_id', '=', org).execute()
  beforeAll(async () => {
    await migrateToLatest(db)
    await clear()
  })
  afterAll(async () => {
    await clear()
    await pool.end()
  })

  it('is off until an owner turns it on, and keeps the other settings', async () => {
    expect(await getRequireTwoFactor(db, org)).toBe(false)
    await setRequireTwoFactor(db, org, true)
    expect(await getRequireTwoFactor(db, org)).toBe(true)
    const settings = await getOrganizationSettings(db, org)
    expect(settings.timeZone).toBeTruthy()
    await setRequireTwoFactor(db, org, false)
    expect(await getRequireTwoFactor(db, org)).toBe(false)
  })
})
