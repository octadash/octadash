import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDb } from './client'
import { migrateToLatest } from './migrate'
import { createProject } from './projects'
import {
  assignMonitoredSubdomains,
  listSubdomains,
  recordSubdomainScan,
  setProjectDomains,
  setSubdomains,
  subdomainScanDue,
} from './subdomains'

const url = process.env.DATABASE_URL
const org = '00000000-0000-4000-8000-00000000500d'
const day = (n: number) => new Date(Date.UTC(2026, 11, n, 12))

describe.skipIf(!url)('subdomains (needs DATABASE_URL)', () => {
  const { db, pool } = createDb(url ?? '', { max: 2 })
  let shop = ''
  let blog = ''

  beforeAll(async () => {
    await migrateToLatest(db)
    await db.deleteFrom('subdomain').where('org_id', '=', org).execute()
    await db.deleteFrom('subdomain_scan').where('org_id', '=', org).execute()
    await db.deleteFrom('project').where('org_id', '=', org).execute()
    shop = (await createProject(db, org, { name: 'Sub Shop' })).id
    blog = (await createProject(db, org, { name: 'Sub Blog' })).id
  })
  afterAll(async () => {
    await db.deleteFrom('subdomain').where('org_id', '=', org).execute()
    await db.deleteFrom('subdomain_scan').where('org_id', '=', org).execute()
    await db.deleteFrom('project').where('org_id', '=', org).execute()
    await pool.end()
  })

  it('keeps the first read as the baseline and marks later names as new', async () => {
    expect(await subdomainScanDue(db, org, 'example.com', day(1))).toBe(true)
    await recordSubdomainScan(db, {
      orgId: org,
      domain: 'example.com',
      hosts: ['app.example.com', 'old.example.com'],
      at: day(1),
    })
    expect(await subdomainScanDue(db, org, 'example.com', day(1))).toBe(false)
    expect(await subdomainScanDue(db, org, 'example.com', day(2))).toBe(true)
    await recordSubdomainScan(db, {
      orgId: org,
      domain: 'example.com',
      hosts: ['app.example.com', 'beta.example.com'],
      at: day(2),
    })
    await setProjectDomains(db, org, shop, ['example.com'])
    const names = await listSubdomains(db, org, [shop])
    expect(names.map((n) => [n.host, n.isNew])).toEqual([
      ['app.example.com', false],
      ['beta.example.com', true],
      ['old.example.com', false],
    ])
    expect(names.find((n) => n.host === 'old.example.com')?.lastSeenAt).toEqual(day(1))
  })

  it('gives a monitored name to its product, and lets people assign or set aside the rest', async () => {
    await assignMonitoredSubdomains(db, org, [{ host: 'app.example.com', projectId: shop }])
    let names = await listSubdomains(db, org, null)
    expect(names.find((n) => n.host === 'app.example.com')?.projectId).toBe(shop)

    const beta = names.find((n) => n.host === 'beta.example.com')?.id ?? ''
    const old = names.find((n) => n.host === 'old.example.com')?.id ?? ''
    expect(await setSubdomains(db, org, [beta], { projectId: blog })).toBe(1)
    expect(await setSubdomains(db, org, [old], { ignored: true })).toBe(1)
    await expect(
      setSubdomains(db, org, [old], { projectId: '00000000-0000-4000-8000-000000000000' }),
    ).rejects.toThrow()

    // The blog sees its name although its monitors use no domain yet.
    expect((await listSubdomains(db, org, [blog])).map((n) => n.host)).toEqual(['beta.example.com'])
    names = await listSubdomains(db, org, [shop])
    expect(names.map((n) => n.host)).toEqual(['app.example.com', 'old.example.com'])
    expect(names.find((n) => n.host === 'old.example.com')?.ignored).toBe(true)

    // A name set aside is not given to a product by a monitor.
    await assignMonitoredSubdomains(db, org, [{ host: 'old.example.com', projectId: shop }])
    expect((await listSubdomains(db, org, null)).find((n) => n.id === old)?.projectId).toBeNull()

    expect(await setSubdomains(db, org, [old], { unassigned: true })).toBe(1)
    expect((await listSubdomains(db, org, null)).find((n) => n.id === old)?.ignored).toBe(false)
  })
})
