import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { auditActors, exportAudit, listAudit, recordAudit } from './audit'
import { createDb } from './client'
import { migrateToLatest } from './migrate'

const url = process.env.DATABASE_URL
const org = '00000000-0000-4000-8000-0000000a0d17'
const other = '00000000-0000-4000-8000-0000000a0d18'
const ana = '00000000-0000-4000-8000-0000000a0001'
const bruno = '00000000-0000-4000-8000-0000000a0002'
const product = '00000000-0000-4000-8000-0000000a0101'

async function text(stream: NodeJS.ReadableStream) {
  let out = ''
  for await (const chunk of stream) out += String(chunk)
  return out
}

describe.skipIf(!url)('audit log (needs DATABASE_URL)', () => {
  const { db, pool } = createDb(url ?? '', { max: 2 })

  beforeAll(async () => {
    await migrateToLatest(db)
    await db.deleteFrom('audit_event').where('org_id', 'in', [org, other]).execute()
    const t0 = Date.parse('2026-12-10T12:00:00Z')
    await recordAudit(db, {
      orgId: org,
      actorId: ana,
      actorName: 'Ana',
      via: 'panel',
      action: 'create_monitor',
      targetId: 'm1',
      targetName: 'Shop API',
      projectId: product,
      detail: { url: 'https://shop.example/health', password: 'hunter2' },
      at: new Date(t0),
    })
    await recordAudit(db, {
      orgId: org,
      actorId: bruno,
      actorName: 'Bruno',
      via: 'mcp',
      tokenId: '00000000-0000-4000-8000-0000000a0f01',
      action: 'delete_channel',
      targetName: 'Team e-mail',
      at: new Date(t0 + 60_000),
    })
    await recordAudit(db, {
      orgId: org,
      actorId: ana,
      actorName: 'Ana',
      via: 'panel',
      action: 'take_emergencies',
      targetName: 'Shop API is down',
      projectId: product,
      at: new Date(t0 + 120_000),
    })
    await recordAudit(db, {
      orgId: other,
      actorId: ana,
      actorName: 'Ana',
      via: 'panel',
      action: 'create_product',
      at: new Date(t0),
    })
  })
  afterAll(async () => {
    await db.deleteFrom('audit_event').where('org_id', 'in', [org, other]).execute()
    await pool.end()
  })

  it('lists the organization’s changes newest first, with item and verb', async () => {
    const { entries, next } = await listAudit(db, org, {})
    expect(entries.map((e) => e.action)).toEqual([
      'take_emergencies',
      'delete_channel',
      'create_monitor',
    ])
    expect(next).toBeNull()
    expect(entries[1]).toMatchObject({ item: 'channel', verb: 'delete', via: 'mcp' })
  })

  it('never keeps a secret that came with the change', async () => {
    const { entries } = await listAudit(db, org, { item: 'monitor' })
    expect(entries[0]?.detail).toEqual({ url: 'https://shop.example/health' })
  })

  it('filters by item, person, product and period, and pages by id', async () => {
    expect((await listAudit(db, org, { actorId: bruno })).entries).toHaveLength(1)
    expect((await listAudit(db, org, { projectId: product })).entries).toHaveLength(2)
    expect((await listAudit(db, org, { item: 'emergency' })).entries[0]?.actorName).toBe('Ana')
    const late = await listAudit(db, org, { from: new Date('2026-12-10T12:01:30Z') })
    expect(late.entries.map((e) => e.action)).toEqual(['take_emergencies'])
    const first = await listAudit(db, org, { limit: 2 })
    expect(first.entries).toHaveLength(2)
    expect(first.next).not.toBeNull()
    const second = await listAudit(db, org, { limit: 2, before: first.next })
    expect(second.entries.map((e) => e.action)).toEqual(['create_monitor'])
  })

  it('names the people who appear in it', async () => {
    const actors = await auditActors(db, org)
    expect(actors.map((a) => a.name)).toEqual(['Ana', 'Bruno'])
  })

  it('exports oldest first as CSV or NDJSON, with the product slug', async () => {
    const products = [{ id: product, slug: 'shop' }]
    const csv = await text(exportAudit(db, org, {}, { format: 'csv', products }))
    const lines = csv.trim().split('\n')
    expect(lines[0]).toBe('at,who,who_id,via,token_id,item,action,target,target_id,product,detail')
    expect(lines).toHaveLength(4)
    expect(lines[1]).toContain('create_monitor')
    expect(lines[1]).toContain(',shop,')
    expect(lines[1]).toContain('"{""url"":""https://shop.example/health""}"')
    const ndjson = await text(
      exportAudit(db, org, { item: 'channel' }, { format: 'ndjson', products }),
    )
    const rows = ndjson
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
    expect(rows).toEqual([
      expect.objectContaining({ who: 'Bruno', action: 'delete_channel', target: 'Team e-mail' }),
    ])
  })
})
