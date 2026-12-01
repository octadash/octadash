import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDb } from './client'
import { migrateToLatest } from './migrate'
import { createMonitor } from './monitors'
import { createProject } from './projects'
import {
  listFindings,
  markSecurityRun,
  productsDueForSecurity,
  recordFindings,
  setFindingAccepted,
} from './security'

const url = process.env.DATABASE_URL
const org = '00000000-0000-4000-8000-0000000005ec'
const day = (n: number) => new Date(Date.UTC(2026, 11, n, 12))

describe.skipIf(!url)('security findings (needs DATABASE_URL)', () => {
  const { db, pool } = createDb(url ?? '', { max: 2 })
  let product = ''
  const site = 'https://shop.example.com'

  beforeAll(async () => {
    await migrateToLatest(db)
    await db.deleteFrom('project').where('org_id', '=', org).execute()
    product = (await createProject(db, org, { name: 'Secure Shop' })).id
  })
  afterAll(async () => {
    await db.deleteFrom('project').where('org_id', '=', org).execute()
    await pool.end()
  })

  const run = (
    n: number,
    found: { check: string; asset: string }[],
    assets = [site, 'example.com'],
  ) =>
    recordFindings(db, {
      orgId: org,
      projectId: product,
      at: day(n),
      assets,
      ran: [
        { check: 'hsts', asset: site },
        { check: 'spf', asset: 'example.com' },
      ],
      found: found.map((f) => ({ ...f, severity: 'high' as const, monitorId: null })),
    })

  it('opens, keeps, resolves and reopens a finding', async () => {
    expect(await run(1, [{ check: 'hsts', asset: site }])).toEqual([
      { check: 'hsts', asset: site, state: 'open' },
    ])
    expect(await run(2, [{ check: 'hsts', asset: site }])).toEqual([])
    let [hsts] = await listFindings(db, org, [product])
    expect(hsts?.state).toBe('open')
    expect(hsts?.firstSeenAt).toEqual(day(1))
    expect(hsts?.lastSeenAt).toEqual(day(2))

    expect(await run(3, [])).toEqual([])
    expect(await listFindings(db, org, [product])).toEqual([])
    expect((await listFindings(db, org, [product], ['resolved']))[0]?.resolvedAt).toEqual(day(3))

    expect(await run(4, [{ check: 'hsts', asset: site }])).toEqual([
      { check: 'hsts', asset: site, state: 'reopened' },
    ])
    ;[hsts] = await listFindings(db, org, [product])
    expect(hsts?.state).toBe('reopened')
    expect(hsts?.resolvedAt).toBeNull()
  })

  it('keeps a finding whose check could not run, and an accepted one', async () => {
    await run(5, [{ check: 'spf', asset: 'example.com' }])
    const spf = (await listFindings(db, org, [product])).find((f) => f.check === 'spf')
    expect(spf).toBeDefined()
    await expect(setFindingAccepted(db, org, spf?.id ?? '', { accepted: true })).rejects.toThrow()
    expect(
      await setFindingAccepted(db, org, spf?.id ?? '', { accepted: true, reason: 'No email sent' }),
    ).toBe(true)
    await recordFindings(db, {
      orgId: org,
      projectId: product,
      at: day(6),
      assets: [site, 'example.com'],
      ran: [],
      found: [{ check: 'spf', asset: 'example.com', severity: 'high', monitorId: null }],
    })
    const after = (await listFindings(db, org, [product])).find((f) => f.check === 'spf')
    expect(after?.state).toBe('accepted')
    expect(after?.acceptedReason).toBe('No email sent')
    expect(await setFindingAccepted(db, org, spf?.id ?? '', { accepted: false })).toBe(true)
    expect((await listFindings(db, org, [product])).find((f) => f.check === 'spf')?.state).toBe(
      'open',
    )
  })

  it('drops findings of assets the product no longer watches', async () => {
    await run(7, [], [site])
    const all = await listFindings(db, org, [product], ['open', 'resolved', 'reopened', 'accepted'])
    expect(all.map((f) => f.asset)).toEqual([site])
  })

  it('lists products with a monitor that are due', async () => {
    await createMonitor(db, org, product, {
      kind: 'site',
      name: 'Shop',
      url: site,
      intervalSeconds: 60,
      graceSeconds: 0,
    })
    const due = await productsDueForSecurity(db, day(8), 100)
    expect(due.map((p) => p.id)).toContain(product)
    await markSecurityRun(db, product, day(8))
    expect((await productsDueForSecurity(db, day(8), 100)).map((p) => p.id)).not.toContain(product)
    expect((await productsDueForSecurity(db, day(9), 100)).map((p) => p.id)).toContain(product)
  })
})
