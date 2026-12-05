import { afterAll, describe, expect, it } from 'vitest'
import { createClickHouse } from './client'
import { toClickHouseTime } from './events'
import { exportRows } from './export'
import { insertUptimeChecks } from './uptime'

const url = process.env.CLICKHOUSE_URL

async function text(stream: NodeJS.ReadableStream): Promise<string> {
  let out = ''
  for await (const chunk of stream) out += chunk.toString()
  return out
}

describe.skipIf(!url)('export (needs CLICKHOUSE_URL)', () => {
  const client = createClickHouse(url ?? 'http://localhost:8123/octadash')
  const org = crypto.randomUUID()
  const a = crypto.randomUUID()
  const b = crypto.randomUUID()
  const monitor = crypto.randomUUID()
  const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000)

  afterAll(async () => {
    await client
      .command({ query: `DELETE FROM uptime_checks WHERE org_id = '${org}'` })
      .catch(() => {})
    await client.close()
  })

  it('streams one organization and period, oldest first, with the product slug', async () => {
    const row = (project: string, minutesAgo: number, up: 0 | 1) => ({
      org_id: org,
      project_id: project,
      monitor_id: monitor,
      timestamp: toClickHouseTime(at(minutesAgo)),
      up,
      status_code: up ? 200 : 503,
      duration_ms: 50,
      error: up ? '' : 'HTTP 503',
      cert_days: null,
    })
    await insertUptimeChecks(client, [row(a, 3, 1), row(b, 2, 0), row(a, 1, 1), row(a, 120, 1)])
    const base = {
      orgId: org,
      kind: 'uptime_checks' as const,
      products: [
        { id: a, slug: 'pagebird' },
        { id: b, slug: 'lumen' },
      ],
      projectIds: null,
      from: at(60),
      to: new Date(),
    }
    const csv = (await text(await exportRows(client, { ...base, format: 'csv' })))
      .trim()
      .split('\n')
    expect(csv[0]?.startsWith('"product","project_id","monitor_id","timestamp","up"')).toBe(true)
    expect(csv[0]).not.toContain('org_id')
    expect(csv.slice(1).map((line) => line.split(',')[0])).toEqual([
      '"pagebird"',
      '"lumen"',
      '"pagebird"',
    ])

    const json = (
      await text(await exportRows(client, { ...base, projectIds: [b], format: 'ndjson' }))
    )
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
    expect(json).toHaveLength(1)
    expect(json[0]).toMatchObject({ product: 'lumen', up: 0, error: 'HTTP 503' })
  })
})
