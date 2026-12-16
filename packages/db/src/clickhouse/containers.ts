import type { ClickHouseClient } from '@clickhouse/client'

/**
 * CPU and memory per container, from the OpenTelemetry Collector's Docker
 * stats (`container.cpu.utilization` in percent, `container.memory.usage.total`
 * and `.limit` in bytes, one series per `container.name`). Read across the
 * whole organization: one collector per server sends every container there,
 * whichever product's key it uses.
 */
export interface ContainerUsage {
  /** Percent of one CPU core; 250 is two and a half cores. */
  cpu: number | null
  memoryBytes: number | null
  /** The container's memory limit; the host's memory when it has none. */
  memoryLimitBytes: number | null
  at: Date
}

export const CONTAINER_METRICS = {
  cpu: 'container.cpu.utilization',
  memory: 'container.memory.usage.total',
  limit: 'container.memory.usage.limit',
} as const

/** Latest point of each container in the last `minutes` (10 by default), by container name. */
export async function containerUsage(
  client: ClickHouseClient,
  orgId: string,
  minutes = 10,
): Promise<Map<string, ContainerUsage>> {
  const result = await client.query({
    query: `
      SELECT
        resource['container.name'] AS container,
        name,
        argMax(value, timestamp) AS value,
        max(timestamp) AS at
      FROM metrics
      WHERE org_id = {org:UUID}
        AND name IN {names:Array(String)}
        AND timestamp >= now64(3) - toIntervalMinute({minutes:UInt32})
        AND resource['container.name'] != ''
      GROUP BY container, name`,
    query_params: { org: orgId, names: Object.values(CONTAINER_METRICS), minutes },
    format: 'JSONEachRow',
  })
  const rows = await result.json<{
    container: string
    name: string
    value: number | null
    at: string
  }>()
  const usage = new Map<string, ContainerUsage>()
  for (const row of rows) {
    const at = new Date(`${row.at.replace(' ', 'T')}Z`)
    const item = usage.get(row.container) ?? {
      cpu: null,
      memoryBytes: null,
      memoryLimitBytes: null,
      at,
    }
    if (at > item.at) item.at = at
    const value = row.value === null || Number.isNaN(row.value) ? null : row.value
    if (row.name === CONTAINER_METRICS.cpu) item.cpu = value
    else if (row.name === CONTAINER_METRICS.memory) item.memoryBytes = value
    else item.memoryLimitBytes = value
    usage.set(row.container, item)
  }
  return usage
}

/**
 * Adds up the containers of one platform item. A platform names its
 * containers after the item's id (Coolify: `<uuid>`, `<uuid>-<time>` for an
 * app, `<service>-<uuid>` for each container of a service), so every
 * container whose name holds the id belongs to it. Null when none does.
 */
export function usageOf(
  usage: Map<string, ContainerUsage>,
  itemId: string,
): (ContainerUsage & { containers: number }) | null {
  if (itemId.length < 8) return null
  const add = (a: number | null, b: number | null) => (a === null ? b : b === null ? a : a + b)
  const matches = [...usage].filter(([container]) => container.includes(itemId))
  if (matches.length === 0) return null
  return matches.reduce<ContainerUsage & { containers: number }>(
    (sum, [, u]) => ({
      cpu: add(sum.cpu, u.cpu),
      memoryBytes: add(sum.memoryBytes, u.memoryBytes),
      memoryLimitBytes: add(sum.memoryLimitBytes, u.memoryLimitBytes),
      at: u.at > sum.at ? u.at : sum.at,
      containers: sum.containers + 1,
    }),
    { cpu: null, memoryBytes: null, memoryLimitBytes: null, at: new Date(0), containers: 0 },
  )
}
