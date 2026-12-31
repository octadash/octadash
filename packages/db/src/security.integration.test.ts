import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDb } from './client'
import { migrateToLatest } from './migrate'
import { createMonitor } from './monitors'
import { createProject } from './projects'
import {
  countOpenFindings,
  listFindings,
  markSecurityRun,
  newSevereFindings,
  productsDueForSecurity,
  recordFindings,
  securityKey,
  setFindingAccepted,
  syncSecurityIncidents,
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

  it('opens one incident per severity for new findings, and ends it when they are handled', async () => {
    const shop = (await createProject(db, org, { name: 'Incident Shop' })).id
    const at = day(10)
    const record = (
      n: number,
      found: { check: string; asset: string; severity: 'critical' | 'high' }[],
    ) =>
      recordFindings(db, {
        orgId: org,
        projectId: shop,
        at: day(n),
        assets: [site, 'example.com', 'old.example.com'],
        ran: [
          { check: 'hsts', asset: site },
          { check: 'tls_old', asset: 'old.example.com' },
          { check: 'orphan_subdomain', asset: 'old.example.com' },
        ],
        found: found.map((f) => ({ ...f, monitorId: null })),
      })
    const incidents = () =>
      db
        .selectFrom('incident')
        .select(['kind', 'level', 'dedupe_key', 'data', 'resolved_at'])
        .where('project_id', '=', shop)
        .orderBy('kind')
        .execute()

    const fresh = await record(10, [
      { check: 'orphan_subdomain', asset: 'old.example.com', severity: 'critical' },
      { check: 'hsts', asset: site, severity: 'high' },
    ])
    expect(await syncSecurityIncidents(db, { orgId: org, projectId: shop, at, fresh })).toBe(true)
    let rows = await incidents()
    expect(rows.map((r) => [r.kind, r.level])).toEqual([
      ['security_critical', 'emergency'],
      ['security_high', 'signal'],
    ])
    expect(rows[0]?.dedupe_key).toBe(securityKey(shop, 'critical'))
    expect(rows[0]?.data).toMatchObject({ count: 1, checks: ['orphan_subdomain'] })

    // Another high finding while the signal is open joins it, with no new incident.
    const more = await record(11, [
      { check: 'orphan_subdomain', asset: 'old.example.com', severity: 'critical' },
      { check: 'hsts', asset: site, severity: 'high' },
      { check: 'tls_old', asset: 'old.example.com', severity: 'high' },
    ])
    await syncSecurityIncidents(db, { orgId: org, projectId: shop, at: day(11), fresh: more })
    rows = await incidents()
    expect(rows).toHaveLength(2)
    expect(rows[1]?.data).toMatchObject({ count: 2 })

    // Accepting the critical one ends its emergency at once.
    const orphan = (await listFindings(db, org, [shop])).find((f) => f.check === 'orphan_subdomain')
    await setFindingAccepted(db, org, orphan?.id ?? '', { accepted: true, reason: 'Ours, parked' })
    rows = await incidents()
    expect(rows[0]?.resolved_at).not.toBeNull()

    // Fixing both high ones ends the signal on the next run.
    const none = await record(12, [])
    await syncSecurityIncidents(db, { orgId: org, projectId: shop, at: day(12), fresh: none })
    rows = await incidents()
    expect(rows.every((r) => r.resolved_at !== null)).toBe(true)
  })

  it('leaves domain expiry to its own rule', async () => {
    const shop = (await createProject(db, org, { name: 'Expiry Shop' })).id
    const fresh = await recordFindings(db, {
      orgId: org,
      projectId: shop,
      at: day(13),
      assets: ['example.com'],
      ran: [{ check: 'domain_expiry', asset: 'example.com' }],
      found: [
        { check: 'domain_expiry', asset: 'example.com', severity: 'critical', monitorId: null },
      ],
    })
    expect(
      await syncSecurityIncidents(db, { orgId: org, projectId: shop, at: day(13), fresh }),
    ).toBe(false)
  })

  it('lists new severe findings with when the product was first checked', async () => {
    const shop = (await createProject(db, org, { name: 'Deploy Shop' })).id
    await createMonitor(db, org, shop, {
      kind: 'site',
      name: 'Site',
      url: 'https://deploy.example.com',
      intervalSeconds: 60,
      graceSeconds: 0,
    })
    await recordFindings(db, {
      orgId: org,
      projectId: shop,
      at: day(20),
      assets: ['https://deploy.example.com'],
      ran: [{ check: 'hsts', asset: 'https://deploy.example.com' }],
      found: [
        { check: 'hsts', asset: 'https://deploy.example.com', severity: 'high', monitorId: null },
      ],
    })
    const found = (await newSevereFindings(db, day(19))).filter((f) => f.projectId === shop)
    expect(found).toHaveLength(1)
    expect(found[0]).toMatchObject({ check: 'hsts', severity: 'high', firstSeenAt: day(20) })
    expect(found[0]?.checkedSince).toBeInstanceOf(Date)
    // Other tests share the database: only this product's.
    const later = await newSevereFindings(db, day(21))
    expect(later.filter((f) => f.projectId === shop)).toEqual([])
    const ids = found.map((f) => f.id)
    expect(await countOpenFindings(db, ids)).toBe(1)
    await setFindingAccepted(db, org, ids[0] as string, {
      accepted: true,
      reason: 'Behind a proxy',
    })
    expect(await countOpenFindings(db, ids)).toBe(0)
    expect(await countOpenFindings(db, [])).toBe(0)
  })
})
