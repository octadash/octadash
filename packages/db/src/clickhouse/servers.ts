import type { ClickHouseClient } from '@clickhouse/client'
import { toClickHouseTime } from './events'

/**
 * Servers, from the OpenTelemetry Collector's host metrics receiver: one per
 * `host.name`, with CPU, memory, each disk and the network. A server belongs to
 * the product whose key its collector uses.
 */
export const HOST_METRICS = {
  cpu: 'system.cpu.utilization',
  load: 'system.cpu.load_average.1m',
  memory: 'system.memory.utilization',
  memoryBytes: 'system.memory.usage',
  disk: 'system.filesystem.utilization',
  diskBytes: 'system.filesystem.usage',
  network: 'system.network.io',
} as const

export interface ServerDisk {
  mountpoint: string
  device: string
  /** 0 to 100. */
  percent: number | null
  sizeBytes: number | null
  usedBytes: number | null
}

export interface ServerUsage {
  host: string
  projectId: string
  /** Busy share of all cores, 0 to 100. */
  cpu: number | null
  load: number | null
  /** 0 to 100. */
  memory: number | null
  memoryUsedBytes: number | null
  memoryTotalBytes: number | null
  disks: ServerDisk[]
  /** Bytes per second over the window, all interfaces but loopback and Docker's. */
  networkIn: number | null
  networkOut: number | null
  at: Date
}

interface GaugeRow {
  host: string
  project: string
  name: string
  state: string
  cpu: string
  mountpoint: string
  device: string
  value: number | null
  at: string
}

interface NetworkRow {
  host: string
  direction: string
  device: string
  bytes: number
  ms: number
}

const chTime = (text: string) => new Date(`${text.replace(' ', 'T')}Z`)
const num = (v: number | null) => (v === null || Number.isNaN(v) ? null : v)

/**
 * The latest reading of every series of each server in the last `minutes` (10
 * by default), put together per server. Rates come from the counters' change
 * across the window; a counter that went back (a reboot) counts nothing.
 */
export function buildServers(gauges: GaugeRow[], network: NetworkRow[]): ServerUsage[] {
  const servers = new Map<string, ServerUsage>()
  const server = (host: string, project: string, at: Date) => {
    let s = servers.get(host)
    if (!s) {
      s = {
        host,
        projectId: project,
        cpu: null,
        load: null,
        memory: null,
        memoryUsedBytes: null,
        memoryTotalBytes: null,
        disks: [],
        networkIn: null,
        networkOut: null,
        at,
      }
      servers.set(host, s)
    }
    if (at > s.at) {
      s.at = at
      s.projectId = project
    }
    return s
  }
  const idle = new Map<string, number[]>()
  const memoryStates = new Map<string, Map<string, number>>()
  const disks = new Map<string, Map<string, ServerDisk & { states: Map<string, number> }>>()
  for (const row of gauges) {
    const s = server(row.host, row.project, chTime(row.at))
    const value = num(row.value)
    if (value === null) continue
    switch (row.name) {
      case HOST_METRICS.cpu:
        if (row.state === 'idle') idle.set(row.host, [...(idle.get(row.host) ?? []), value])
        break
      case HOST_METRICS.load:
        s.load = value
        break
      case HOST_METRICS.memory:
        if (row.state === 'used') s.memory = value * 100
        break
      case HOST_METRICS.memoryBytes: {
        const states = memoryStates.get(row.host) ?? new Map()
        states.set(row.state, value)
        memoryStates.set(row.host, states)
        break
      }
      case HOST_METRICS.disk:
      case HOST_METRICS.diskBytes: {
        const byMount = disks.get(row.host) ?? new Map()
        const disk = byMount.get(row.mountpoint) ?? {
          mountpoint: row.mountpoint,
          device: row.device,
          percent: null,
          sizeBytes: null,
          usedBytes: null,
          states: new Map<string, number>(),
        }
        if (row.name === HOST_METRICS.disk) disk.percent = value * 100
        else disk.states.set(row.state, value)
        byMount.set(row.mountpoint, disk)
        disks.set(row.host, byMount)
        break
      }
    }
  }
  for (const [host, values] of idle) {
    const s = servers.get(host)
    if (s && values.length > 0)
      s.cpu = Math.max(0, (1 - values.reduce((a, b) => a + b, 0) / values.length) * 100)
  }
  for (const [host, states] of memoryStates) {
    const s = servers.get(host)
    if (!s) continue
    const used = states.get('used') ?? null
    // What the system counts: used, free, buffered and cached; slab is inside "used".
    const total = ['used', 'free', 'buffered', 'cached'].reduce(
      (sum, state) => sum + (states.get(state) ?? 0),
      0,
    )
    s.memoryUsedBytes = used
    s.memoryTotalBytes = total > 0 ? total : null
    if (s.memory === null && used !== null && total > 0) s.memory = (used / total) * 100
  }
  for (const [host, byMount] of disks) {
    const s = servers.get(host)
    if (!s) continue
    s.disks = [...byMount.values()]
      .map(({ states, ...disk }) => {
        const used = states.get('used') ?? null
        const size =
          states.size > 0 ? [...states.values()].reduce((a, b) => a + b, 0) : disk.sizeBytes
        return {
          ...disk,
          usedBytes: used,
          sizeBytes: size,
          percent: disk.percent ?? (used !== null && size ? (used / size) * 100 : null),
        }
      })
      .sort((a, b) => (b.percent ?? -1) - (a.percent ?? -1))
  }
  for (const row of network) {
    const s = servers.get(row.host)
    if (!s || row.ms <= 0 || row.bytes < 0) continue
    const rate = row.bytes / (row.ms / 1000)
    if (row.direction === 'receive') s.networkIn = (s.networkIn ?? 0) + rate
    else if (row.direction === 'transmit') s.networkOut = (s.networkOut ?? 0) + rate
  }
  return [...servers.values()].sort((a, b) => a.host.localeCompare(b.host))
}

/** Every server of an organization (or of some products) that sent in the last `minutes`. */
export async function serverUsage(
  client: ClickHouseClient,
  orgId: string,
  projectIds: string[] | null,
  minutes = 10,
): Promise<ServerUsage[]> {
  if (projectIds?.length === 0) return []
  const scope = projectIds ? 'AND project_id IN {projects:Array(UUID)}' : ''
  const params = {
    org: orgId,
    projects: projectIds ?? [],
    minutes,
    gauges: [
      HOST_METRICS.cpu,
      HOST_METRICS.load,
      HOST_METRICS.memory,
      HOST_METRICS.memoryBytes,
      HOST_METRICS.disk,
      HOST_METRICS.diskBytes,
    ],
    network: HOST_METRICS.network,
  }
  const [gauges, network] = await Promise.all([
    client
      .query({
        query: `
          SELECT
            resource['host.name'] AS host,
            argMax(toString(project_id), timestamp) AS project,
            name,
            attributes['state'] AS state,
            attributes['cpu'] AS cpu,
            attributes['mountpoint'] AS mountpoint,
            any(attributes['device']) AS device,
            argMax(value, timestamp) AS value,
            max(timestamp) AS at
          FROM metrics
          WHERE org_id = {org:UUID} ${scope}
            AND name IN {gauges:Array(String)}
            AND timestamp >= now64(3) - toIntervalMinute({minutes:UInt32})
            AND resource['host.name'] != ''
          GROUP BY host, name, state, cpu, mountpoint`,
        query_params: params,
        format: 'JSONEachRow',
      })
      .then((r) => r.json<GaugeRow>()),
    client
      .query({
        query: `
          SELECT
            resource['host.name'] AS host,
            attributes['direction'] AS direction,
            attributes['device'] AS device,
            argMax(value, timestamp) - argMin(value, timestamp) AS bytes,
            dateDiff('millisecond', min(timestamp), max(timestamp)) AS ms
          FROM metrics
          WHERE org_id = {org:UUID} ${scope}
            AND name = {network:String}
            AND timestamp >= now64(3) - toIntervalMinute({minutes:UInt32})
            AND resource['host.name'] != ''
          GROUP BY host, direction, device`,
        query_params: params,
        format: 'JSONEachRow',
      })
      .then((r) => r.json<NetworkRow>()),
  ])
  return buildServers(
    gauges,
    network.map((n) => ({ ...n, bytes: Number(n.bytes), ms: Number(n.ms) })),
  )
}

export interface DiskTrend {
  orgId: string
  projectId: string
  host: string
  mountpoint: string
  /** The last hour's mean, 0 to 1. */
  current: number
  /** Change per hour, from a straight line through the hourly means. */
  perHour: number
  /** Hours with a reading. */
  points: number
}

/** Hours of history the disk forecast draws its line through. */
export const DISK_TREND_HOURS = 72

/**
 * Every disk of every server (or of one organization's), with its hourly trend
 * over the last three days.
 */
export async function diskTrends(
  client: ClickHouseClient,
  at: Date,
  hours = DISK_TREND_HOURS,
  orgId?: string,
): Promise<DiskTrend[]> {
  const from = new Date(at.getTime() - hours * 3_600_000)
  const result = await client.query({
    query: `
      SELECT
        toString(org_id) AS orgId,
        argMax(project, h) AS projectId,
        host,
        mountpoint,
        argMax(u, h) AS current,
        tupleElement(simpleLinearRegression(h, u), 1) AS perHour,
        count() AS points
      FROM (
        SELECT
          org_id,
          argMax(toString(project_id), timestamp) AS project,
          resource['host.name'] AS host,
          attributes['mountpoint'] AS mountpoint,
          dateDiff('hour', {from:DateTime64(3, 'UTC')}, toStartOfHour(timestamp)) AS h,
          avg(value) AS u
        FROM metrics
        WHERE name = {name:String}
          ${orgId ? 'AND org_id = {org:UUID}' : ''}
          AND timestamp >= {from:DateTime64(3, 'UTC')}
          AND timestamp < {to:DateTime64(3, 'UTC')}
          AND resource['host.name'] != ''
          AND value IS NOT NULL
        GROUP BY org_id, host, mountpoint, h
      )
      GROUP BY org_id, host, mountpoint`,
    query_params: {
      name: HOST_METRICS.disk,
      ...(orgId ? { org: orgId } : {}),
      from: toClickHouseTime(from),
      to: toClickHouseTime(at),
    },
    format: 'JSONEachRow',
  })
  const rows = await result.json<{
    orgId: string
    projectId: string
    host: string
    mountpoint: string
    current: number
    perHour: number
    points: string | number
  }>()
  return rows.map((r) => ({
    ...r,
    current: Number(r.current),
    perHour: Number.isFinite(Number(r.perHour)) ? Number(r.perHour) : 0,
    points: Number(r.points),
  }))
}

/** Hours of data a disk needs before its line means anything. */
export const DISK_TREND_MIN_POINTS = 6

/**
 * Hours until a disk is full at its pace, or null when it is not filling (or
 * there is too little history to tell).
 */
export function hoursUntilFull(trend: Pick<DiskTrend, 'current' | 'perHour' | 'points'>) {
  if (trend.points < DISK_TREND_MIN_POINTS || trend.perHour <= 0) return null
  return Math.max(0, (1 - trend.current) / trend.perHour)
}
