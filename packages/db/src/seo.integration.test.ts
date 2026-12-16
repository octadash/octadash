import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDb } from './client'
import { migrateToLatest } from './migrate'
import { createMonitor } from './monitors'
import { createProject } from './projects'
import {
  lastSecurityRuns,
  listFindings,
  markSecurityRun,
  productsDueForSecurity,
  recordFindings,
  seoKey,
  setFindingAccepted,
  syncSeoIncident,
} from './security'

const url = process.env.DATABASE_URL
const org = '00000000-0000-4000-8000-0000000005e0'
const day = (n: number) => new Date(Date.UTC(2026, 11, n, 12))

describe.skipIf(!url)('SEO findings (needs DATABASE_URL)', () => {
  const { db, pool } = createDb(url ?? '', { max: 2 })
  let product = ''
  const site = 'https://shop.example.com/'

  beforeAll(async () => {
    await migrateToLatest(db)
    await db.deleteFrom('project').where('org_id', '=', org).execute()
    product = (await createProject(db, org, { name: 'Found Shop' })).id
  })
  afterAll(async () => {
    await db.deleteFrom('project').where('org_id', '=', org).execute()
    await pool.end()
  })

  const run = (n: number, found: { check: string; severity: 'critical' | 'low' }[]) =>
    recordFindings(
      db,
      {
        orgId: org,
        projectId: product,
        at: day(n),
        assets: [site],
        ran: [
          { check: 'noindex', asset: site },
          { check: 'description_missing', asset: site },
        ],
        found: found.map((f) => ({ ...f, asset: site, monitorId: null })),
      },
      'seo',
    )

  it('keeps SEO findings apart from Security, with their own incident', async () => {
    const fresh = await run(1, [
      { check: 'noindex', severity: 'critical' },
      { check: 'description_missing', severity: 'low' },
    ])
    expect(fresh).toHaveLength(2)
    expect(await listFindings(db, org, [product])).toEqual([])
    const seo = await listFindings(db, org, [product], undefined, 'seo')
    expect(seo.map((f) => f.check)).toEqual(['noindex', 'description_missing'])

    expect(await syncSeoIncident(db, { orgId: org, projectId: product, at: day(1), fresh })).toBe(
      true,
    )
    const open = await db
      .selectFrom('incident')
      .select(['kind', 'data', 'resolved_at'])
      .where('dedupe_key', '=', seoKey(product))
      .executeTakeFirstOrThrow()
    expect(open.kind).toBe('seo_blocked')
    expect(open.data).toMatchObject({ count: 1, checks: ['noindex'] })

    // Set aside with a reason: the incident ends.
    const noindex = seo.find((f) => f.check === 'noindex')
    expect(
      await setFindingAccepted(
        db,
        org,
        noindex?.id ?? '',
        { accepted: true, reason: 'The app is behind a login.' },
        'seo',
      ),
    ).toBe(true)
    const closed = await db
      .selectFrom('incident')
      .select('resolved_at')
      .where('dedupe_key', '=', seoKey(product))
      .executeTakeFirstOrThrow()
    expect(closed.resolved_at).not.toBeNull()

    // A run that no longer sees the description problem resolves it.
    await run(2, [{ check: 'noindex', severity: 'critical' }])
    const after = await listFindings(db, org, [product], ['resolved'], 'seo')
    expect(after.map((f) => f.check)).toEqual(['description_missing'])
  })

  it('picks products with a page monitor, by their own SEO runs', async () => {
    await createMonitor(db, org, product, {
      kind: 'site',
      name: 'Shop',
      url: site,
      intervalSeconds: 60,
      graceSeconds: 0,
    })
    const due = await productsDueForSecurity(db, day(3), 50, 'seo')
    expect(due.map((p) => p.id)).toContain(product)
    await markSecurityRun(db, product, day(3), 'seo')
    expect((await lastSecurityRuns(db, [product], 'seo')).get(product)).toEqual(day(3))
    expect((await lastSecurityRuns(db, [product])).get(product)).toBeUndefined()
    const later = await productsDueForSecurity(db, day(3), 50, 'seo')
    expect(later.map((p) => p.id)).not.toContain(product)
  })
})
