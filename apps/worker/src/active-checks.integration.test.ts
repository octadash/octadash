import { createLogger } from '@octadash/core'
import {
  confirmDomainByOwner,
  createClickHouse,
  createDb,
  createMonitor,
  createProject,
  listFindings,
  migrateToLatest,
  startDomainProof,
} from '@octadash/db'
import type { PgBoss } from 'pg-boss'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createAlerts } from './alerts'

const pgUrl = process.env.DATABASE_URL
const chUrl = process.env.CLICKHOUSE_URL

describe.skipIf(!pgUrl || !chUrl)(
  'active security checks (needs DATABASE_URL and CLICKHOUSE_URL)',
  () => {
    const { db, pool } = createDb(pgUrl ?? '', { max: 2 })
    const clickhouse = createClickHouse(chUrl ?? 'http://localhost:8123/octadash')
    const org = crypto.randomUUID()
    // A domain no other test uses, proved; and one that is not.
    const proved = `proved-${org.slice(0, 8)}.com`
    const other = `other-${org.slice(0, 8)}.com`
    const asked: string[] = []
    const probed: string[] = []

    const alerts = createAlerts({
      db,
      clickhouse,
      boss: { send: async () => null } as unknown as PgBoss,
      secret: 'x'.repeat(32),
      panelUrl: 'http://localhost',
      log: createLogger('test', 'silent'),
      security: {
        resolver: {
          resolveTxt: async () => [],
          resolveCname: async () => [],
          resolve4: async () => [],
        },
        subdomainHosts: async () => [],
        rdap: { expiry: async () => null } as never,
        fetchHeaders: async (url) => ({ url, status: 200, headers: new Headers() }),
        probeTls: async () => null,
        readPage: async () => ({ status: 200, headers: new Headers(), body: '<html></html>' }),
        fetchExact: async (url) => {
          asked.push(url)
          return url === `https://app.${proved}/.env`
            ? { status: 200, contentType: 'text/plain', body: 'API_KEY=secret\n' }
            : { status: 404, contentType: 'text/html', body: '' }
        },
        resolveAll: async (host) => (host.endsWith(proved) ? ['203.0.113.10', '203.0.113.99'] : []),
        ownAddresses: async () => new Set(['203.0.113.99']),
        probePort: async (ip, port) => {
          probed.push(`${ip}:${port}`)
          return port === 6379
        },
      },
    })

    beforeAll(() => migrateToLatest(db))
    afterAll(() => pool.end())

    it('looks for files and ports only on proved domains, never on its own server', async () => {
      const product = await createProject(db, org, { name: 'Shop' })
      const monitor = { intervalSeconds: 60, graceSeconds: 0 }
      await createMonitor(db, org, product.id, {
        ...monitor,
        name: 'App',
        kind: 'site',
        url: `https://app.${proved}/`,
      })
      await createMonitor(db, org, product.id, {
        ...monitor,
        name: 'Blog',
        kind: 'site',
        url: `https://blog.${other}/`,
      })
      await startDomainProof(db, org, proved)
      await confirmDomainByOwner(db, org, proved, 'user-1', new Date())

      // Other tests' products may be due too: run until this one was checked.
      for (let i = 0; i < 20; i++) {
        await alerts.checkSecurity()
        const ran = await db
          .selectFrom('security_run')
          .select('project_id')
          .where('project_id', '=', product.id)
          .executeTakeFirst()
        if (ran) break
      }

      expect(asked.some((u) => u.includes(other))).toBe(false)
      expect(asked).toContain(`https://app.${proved}/.env`)
      expect(probed.every((p) => p.startsWith('203.0.113.10:'))).toBe(true)
      const findings = await listFindings(db, org, [product.id])
      const active = findings.filter(
        (f) => f.check.startsWith('exposed_') || f.check === 'open_port',
      )
      expect(active.map((f) => [f.check, f.asset, f.severity]).sort()).toEqual([
        ['exposed_env', `https://app.${proved}`, 'critical'],
        ['open_port', `app.${proved}:6379`, 'critical'],
      ])
    })
  },
)
