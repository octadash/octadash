import {
  covers,
  getOrganizationSettings,
  listMaintenance,
  listOpenIncidents,
  listOrgMonitors,
  listOrgSources,
  listProjects,
  listUptimeLocations,
  type MonitorStats,
  monitorStats,
  type PlaceCheck,
  type ProductUptimeHistory,
  placesNow,
  type UptimeTotals,
  uptimeHistory,
  uptimeTotals,
} from '@octadash/db'
import type { PeriodChoice } from '@/lib/period'
import {
  type MonitorState,
  monitorState,
  type OpenMonitorIncident,
  type SameIpGroup,
  sameIpGroups,
  type UptimePeriod,
  uptimePeriod,
} from '@/lib/uptime-board'
import { services } from './context'
import { sameServerUrls } from './same-server'

type Monitor = Awaited<ReturnType<typeof listOrgMonitors>>[number]
type Project = Awaited<ReturnType<typeof listProjects>>[number]

export interface BoardMonitorData {
  monitor: Monitor
  state: MonitorState
  stats: MonitorStats | null
  history: ProductUptimeHistory | null
  sameServer: boolean
  /**
   * Checked from more than one place in the last 15 minutes and some see it
   * down: their names (empty is this server) and how many places checked.
   */
  places: { down: string[]; checked: number } | null
  /** The maintenance window covering it now: when it ends. Null: none. */
  maintenanceUntil: Date | null
}

/** A maintenance window as the board shows it: what it covers in scope. */
export interface BoardMaintenance {
  id: string
  title: string
  startsAt: Date
  endsAt: Date
  repeat: 'daily' | 'weekly' | null
  /** "Loja" for a whole product, "Loja · API" for one monitor. */
  covers: { product: string; monitor: string | null }[]
}

export interface BoardProductData {
  project: Project
  monitors: BoardMonitorData[]
  history: ProductUptimeHistory | null
}

export interface UptimeBoard {
  period: UptimePeriod
  timeZone: string
  /** Products with at least one monitor. */
  products: BoardProductData[]
  /** Products in scope that do not use Uptime. */
  without: Project[]
  totals: UptimeTotals
  previous: UptimeTotals
  sameIp: SameIpGroup[]
  /** Source id to name, for monitors linked to a source ("Docs"). */
  sources: Record<string, string>
  /** False when ClickHouse did not answer: numbers are missing, states still show. */
  complete: boolean
  /** Windows going on now, and the ones starting in the next 7 days (at most 3). */
  maintenance: { now: BoardMaintenance[]; next: BoardMaintenance[] }
}

/** How far ahead the board shows the next maintenance windows. */
export const MAINTENANCE_AHEAD_MS = 7 * 86_400_000

const EMPTY: UptimeTotals = { checks: 0, ups: 0, medianMs: null }

/**
 * Everything the Uptime board shows, for every product (`projectIds` null), a
 * group or one product. States come from Postgres; numbers and bars from
 * ClickHouse, which may fail without taking the page down.
 */
export async function loadUptimeBoard(
  orgId: string,
  projectIds: string[] | null,
  choice: PeriodChoice,
  now = new Date(),
): Promise<UptimeBoard> {
  const { db, clickhouse, env } = services()
  const keep = (id: string) => projectIds === null || projectIds.includes(id)
  const [settings, allProjects, allMonitors, incidents, allSources, locations, windows] =
    await Promise.all([
      getOrganizationSettings(db, orgId),
      listProjects(db, orgId),
      listOrgMonitors(db, orgId),
      listOpenIncidents(db, orgId),
      listOrgSources(db, orgId),
      listUptimeLocations(db),
      listMaintenance(db, orgId, { since: now, ...(projectIds ? { projectIds } : {}) }),
    ])
  const timeZone = settings.timeZone
  const period = uptimePeriod(choice, now, timeZone)
  const projects = allProjects.filter((p) => keep(p.id))
  const monitors = allMonitors.filter((m) => keep(m.project_id))
  const ids = monitors.map((m) => m.id)
  const scope = {
    orgId,
    projectIds: projects.map((p) => p.id),
    from: period.from,
    to: period.to,
    timeZone,
  }

  let complete = true
  const safe = <T>(promise: Promise<T>, fallback: T) =>
    promise.catch(() => {
      complete = false
      return fallback
    })
  const names = new Map(locations.map((l) => [l.id, l.name]))
  const [stats, recent, byProduct, byMonitor, totals, previous, sameServer, now15] =
    await Promise.all([
      safe(
        monitorStats(clickhouse, orgId, ids, { from: period.from, to: period.to }),
        new Map<string, MonitorStats>(),
      ),
      safe(
        monitorStats(clickhouse, orgId, ids, {
          from: new Date(now.getTime() - 3_600_000),
          to: now,
        }),
        new Map<string, MonitorStats>(),
      ),
      safe(uptimeHistory(clickhouse, scope, period.bucket), new Map()),
      safe(uptimeHistory(clickhouse, scope, period.bucket, 'monitor'), new Map()),
      safe(uptimeTotals(clickhouse, scope), EMPTY),
      safe(uptimeTotals(clickhouse, { ...scope, ...period.previous }), EMPTY),
      sameServerUrls(
        env.OCTADASH_URL,
        monitors.flatMap((m) => (m.url ? [m.url] : [])),
      ).catch(() => new Set<string>()),
      // Only with other places: one place says nothing a state does not.
      locations.length > 0
        ? safe(placesNow(clickhouse, orgId, ids), new Map<string, PlaceCheck[]>())
        : new Map<string, PlaceCheck[]>(),
    ])
  const placesOf = (monitorId: string) => {
    const checks = (now15.get(monitorId) ?? []).filter(
      (c) => c.location === '' || names.has(c.location),
    )
    const down = checks.filter((c) => !c.up)
    if (checks.length < 2 || down.length === 0) return null
    return { down: down.map((c) => names.get(c.location) ?? ''), checked: checks.length }
  }

  // What each window covers in scope; a window touching only other products is left out.
  const inScope = windows
    .map((w) => ({ ...w, targets: w.targets.filter((t) => keep(t.projectId)) }))
    .filter((w) => w.targets.length > 0)
  const current = inScope.filter((w) => w.startsAt <= now)
  const maintenanceUntil = (projectId: string, monitorId: string) => {
    const ends = current
      .filter((w) => covers(w.targets, projectId, monitorId))
      .map((w) => w.endsAt.getTime())
    return ends.length > 0 ? new Date(Math.max(...ends)) : null
  }
  const boardWindow = (w: (typeof inScope)[number]): BoardMaintenance => ({
    id: w.id,
    title: w.title,
    startsAt: w.startsAt,
    endsAt: w.endsAt,
    repeat: w.repeat,
    covers: w.targets.map((t) => ({ product: t.projectName, monitor: t.monitorName })),
  })

  const products: BoardProductData[] = []
  const without: Project[] = []
  for (const project of projects) {
    const own = monitors.filter((m) => m.project_id === project.id)
    if (own.length === 0) {
      without.push(project)
      continue
    }
    products.push({
      project,
      history: byProduct.get(project.id) ?? null,
      monitors: own.map((monitor) => {
        const s = stats.get(monitor.id) ?? null
        return {
          monitor,
          stats: s,
          history: byMonitor.get(monitor.id) ?? null,
          sameServer: !!monitor.url && sameServer.has(monitor.url),
          places: placesOf(monitor.id),
          maintenanceUntil: maintenanceUntil(project.id, monitor.id),
          state: monitorState(
            monitor,
            {
              lastAt: s?.lastAt ?? null,
              lastUp: s?.lastUp ?? null,
              lastError: s?.lastError ?? null,
              periodMedianMs: s?.medianMs ?? null,
              recentMedianMs: recent.get(monitor.id)?.medianMs ?? null,
            },
            timeZone,
            now,
          ),
        }
      }),
    })
  }

  const open: OpenMonitorIncident[] = incidents
    .filter((i) => keep(i.project_id))
    .map((i) => ({ ...i, data: (i.data ?? {}) as Record<string, unknown> }))

  return {
    sources: Object.fromEntries(allSources.map((s) => [s.id, s.name])),
    period,
    timeZone,
    products,
    without,
    totals,
    previous,
    sameIp: sameIpGroups(open),
    complete,
    maintenance: {
      now: current.map(boardWindow),
      next: inScope
        .filter(
          (w) => w.startsAt > now && w.startsAt.getTime() - now.getTime() <= MAINTENANCE_AHEAD_MS,
        )
        .slice(0, 3)
        .map(boardWindow),
    },
  }
}
