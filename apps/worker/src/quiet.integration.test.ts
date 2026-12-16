import { createLogger } from '@octadash/core'
import { createClickHouse, createDb, createProject, migrateToLatest } from '@octadash/db'
import { MemoryServicesHeard } from '@octadash/queue'
import type { PgBoss } from 'pg-boss'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createAlerts } from './alerts'

const pgUrl = process.env.DATABASE_URL
const chUrl = process.env.CLICKHOUSE_URL
const HOUR = 3_600_000

describe.skipIf(!pgUrl || !chUrl)(
  'products stopped together (needs DATABASE_URL and CLICKHOUSE_URL)',
  () => {
    const { db, pool } = createDb(pgUrl ?? '', { max: 2 })
    const clickhouse = createClickHouse(chUrl ?? 'http://localhost:8123/octadash')
    const org = crypto.randomUUID()
    const heard = new MemoryServicesHeard()
    const alerts = createAlerts({
      db,
      clickhouse,
      boss: { send: async () => null } as unknown as PgBoss,
      secret: 'x'.repeat(32),
      panelUrl: 'http://localhost',
      log: createLogger('test', 'silent'),
      eventsHeard: heard,
    })
    const time = (d: Date) => d.toISOString().replace('T', ' ').replace('Z', '')

    beforeAll(() => migrateToLatest(db))
    afterAll(async () => {
      await clickhouse.command({ query: `ALTER TABLE events DELETE WHERE org_id = '${org}'` })
      await clickhouse.close()
      await pool.end()
    })

    it('opens one signal naming the products that stopped together, and closes it when they send', async () => {
      const shop = await createProject(db, org, { name: 'Shop' })
      const blog = await createProject(db, org, { name: 'Blog' })
      const api = await createProject(db, org, { name: 'Api' })
      const hourStart = Math.floor(Date.now() / HOUR) * HOUR
      // 30 events in each of the 24 hours before the current one, for the three.
      const rows = [shop, blog, api].flatMap((p) =>
        Array.from({ length: 24 * 30 }, (_, i) => {
          const at = new Date(hourStart - (Math.floor(i / 30) + 1) * HOUR + 30 * 60_000)
          return {
            org_id: org,
            project_id: p.id,
            uuid: crypto.randomUUID(),
            timestamp: time(at),
            received_at: time(at),
            event: 'opened',
            distinct_id: '',
            retention_days: 395,
          }
        }),
      )
      await clickhouse.insert({ table: 'events', format: 'JSONEachRow', values: rows })
      const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000)
      await heard.mark([{ orgId: org, projectId: blog.id, service: 'events' }], ago(50))
      await heard.mark([{ orgId: org, projectId: shop.id, service: 'events' }], ago(40))
      await heard.mark([{ orgId: org, projectId: api.id, service: 'events' }], ago(1))

      await alerts.checkQuietProducts()
      const open = await db
        .selectFrom('incident')
        .selectAll()
        .where('org_id', '=', org)
        .where('kind', '=', 'products_quiet')
        .execute()
      expect(open).toHaveLength(1)
      expect(open[0]).toMatchObject({ project_id: blog.id, level: 'signal', resolved_at: null })
      expect(open[0]?.data).toMatchObject({
        count: 2,
        steady: 3,
        all: false,
        products: [
          { id: blog.id, name: 'Blog' },
          { id: shop.id, name: 'Shop' },
        ],
      })

      // A second run keeps the one signal.
      await alerts.checkQuietProducts()
      const again = await db
        .selectFrom('incident')
        .select('id')
        .where('org_id', '=', org)
        .where('kind', '=', 'products_quiet')
        .execute()
      expect(again).toHaveLength(1)

      // One of the two sends again: fewer than 2 still quiet, it closes.
      await heard.mark([{ orgId: org, projectId: shop.id, service: 'events' }], new Date())
      await alerts.checkQuietProducts()
      const closed = await db
        .selectFrom('incident')
        .select('resolved_at')
        .where('org_id', '=', org)
        .where('kind', '=', 'products_quiet')
        .executeTakeFirst()
      expect(closed?.resolved_at).not.toBeNull()
    })
  },
)
