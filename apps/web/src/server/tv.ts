import {
  getGroupBySlug,
  getOrganizationSettings,
  listHappenings,
  listMaintenance,
  listOrgMonitors,
  listProjects,
  opensArea,
  type TvActivity,
  tvActivity,
} from '@octadash/db'
import type { StripItem } from '@/lib/emergency-strip'
import { type ProductStatus, worstStatus } from '@/lib/monitors'
import { startOfDay } from '@/lib/traffic'
import type { TvMetric, TvSettings } from '@/lib/tv'
import { chartArea, loadCharts } from './charts'
import { services } from './context'
import { loadStrip } from './emergency-strip'
import { loadLatestPayments } from './money'
import { limitOverview, loadOverview, type OverviewRow } from './overview'

export interface TvTile {
  id: string
  name: string
  status: ProductStatus
  /** The product's open emergency, oldest first, or its signal. */
  emergency: StripItem | null
  signal: StripItem | null
  /** On every page: something is going on. */
  pinned: boolean
  activity: TvActivity | null
  /**
   * The chosen numbers. A number is left out when the product does not use
   * its area (no gateway, no Errors...); null when it could not be read.
   */
  values: Partial<Record<TvMetric, number | null>>
  /**
   * A maintenance window on the product or one of its monitors: going on now
   * (until `at`), or the next one starting in the next 24 hours (at `at`).
   */
  maintenance: { now: boolean; at: number } | null
}

/** The organization's day so far against yesterday up to the same hour. */
export interface TvTotals {
  /** Minor units of `currency`. */
  money: { currency: string; revenue: number; previous: number; mrr: number | null } | null
  /** Minor units of `currency`; the month so far and its forecast. */
  costs: {
    currency: string
    spend: number
    previous: number
    month: number
    forecast: number
  } | null
  signups: { count: number; previous: number } | null
  errors: { events: number; previous: number; newIssues: number } | null
  visitors: { count: number; previous: number } | null
}

export interface TvPayment {
  key: string
  product: string
  status: string
  /** Minor units of `currency`, as the gateway charged it. */
  amount: number
  currency: string
  at: number
}

export interface TvHappening {
  at: number
  kind: 'down' | 'signal' | 'back' | 'took'
  incident: string
  product: string
  name: string | null
  person: string | null
}

/** A saved chart asked on the TV, ready to draw. */
export interface TvChart {
  id: string
  name: string
  product: string
  display: 'line' | 'bar' | 'number'
  measure: string
  property: string | null
  period: string
  /** The number of a "number" chart. */
  total: number | null
  unit: string
  /** Each line's value; `other` and `missing` are words the screen writes. */
  lines: { value: string | null; other?: true; points: { at: string; value: number }[] }[]
  long: boolean
  stacked: boolean
}

export interface TvData {
  /** The screen's title: "All products", a group or a product name. */
  title: string | null
  timeZone: string
  /** The organization's currency: totals and tile money are in it. */
  currency: string
  serverNow: number
  tiles: TvTile[]
  emergencies: StripItem[]
  happened: TvHappening[]
  totals: TvTotals
  /** The newest payments of the products on this screen; null when none has a gateway. */
  payments: TvPayment[] | null
  online: number
  /** Saved charts of the products on this screen asked on the TV, in order. */
  charts: TvChart[]
  /** False when ClickHouse did not answer: numbers show "—". */
  complete: boolean
}

/** Each number of a tile; undefined when the product does not use the area. */
const VALUE: Record<
  TvMetric,
  (a: TvActivity | null, row: OverviewRow | undefined) => number | null | undefined
> = {
  visitorsNow: (a) => a?.visitorsNow ?? null,
  pageviewsToday: (a) => a?.pageviewsToday ?? null,
  eventsToday: (a) => a?.eventsToday ?? null,
  responseMs: (a) => a?.responseMs ?? null,
  revenueToday: (_, row) => row?.money?.revenue,
  signupsToday: (_, row) => row?.signups?.count,
  errorsToday: (_, row) => row?.errors?.events,
  costToday: (_, row) => row?.costs?.cost,
}

/** The area each number belongs to, for a screen limited to some areas. */
const METRIC_AREA: Record<TvMetric, string> = {
  visitorsNow: 'traffic',
  pageviewsToday: 'traffic',
  eventsToday: 'usage',
  responseMs: 'uptime',
  revenueToday: 'money',
  signupsToday: 'usage',
  errorsToday: 'errors',
  costToday: 'costs',
}

const TODAY = { id: 'today' } as const

/**
 * Everything one TV screen shows. Emergencies of every product reach the
 * strip, even of products not on this screen, as on the panel.
 */
export async function loadTv(
  orgId: string,
  settings: TvSettings,
  now = new Date(),
  /** The products a limited member sees on the signed-in TV page; `null`: every product. */
  access: string[] | null = null,
  /** The areas a limited member opens on the signed-in TV page; `null`: every area. */
  areas: readonly string[] | null = null,
): Promise<TvData | null> {
  const { db, clickhouse } = services()
  const [org, everyProject, monitors, windows] = await Promise.all([
    getOrganizationSettings(db, orgId),
    listProjects(db, orgId),
    listOrgMonitors(db, orgId),
    listMaintenance(db, orgId, { since: now }),
  ])
  /** The product's window now (the last to end), else its next within a day. */
  const maintenanceOf = (projectId: string): TvTile['maintenance'] => {
    const mine = windows.filter((w) => w.targets.some((t) => t.projectId === projectId))
    const current = mine.filter((w) => w.startsAt <= now)
    if (current.length > 0)
      return { now: true, at: Math.max(...current.map((w) => w.endsAt.getTime())) }
    const next = mine.find((w) => w.startsAt.getTime() - now.getTime() <= 86_400_000)
    return next ? { now: false, at: next.startsAt.getTime() } : null
  }
  const projects = everyProject.filter((p) => access === null || access.includes(p.id))
  let shown = projects
  let title: string | null = null
  if (settings.scope.startsWith('g:')) {
    const group = await getGroupBySlug(db, orgId, settings.scope.slice(2))
    if (!group) return null
    shown = projects.filter((p) => group.project_ids.includes(p.id))
    title = group.name
  } else if (settings.scope.startsWith('p:')) {
    shown = projects.filter((p) => p.slug === settings.scope.slice(2))
    if (shown.length === 0) return null
    title = shown[0]?.name ?? null
  }
  const ids = shown.map((p) => p.id)

  let complete = true
  const [strip, activity, happened, overview, charts] = await Promise.all([
    loadStrip(orgId, '', false, now, true, access),
    tvActivity(clickhouse, orgId, ids, startOfDay(now, org.timeZone), now).catch(() => {
      complete = false
      return new Map<string, TvActivity>()
    }),
    listHappenings(db, orgId, new Date(now.getTime() - 86_400_000), 8, now),
    loadOverview(orgId, shown, TODAY, now, { lean: true }).then((o) => limitOverview(o, areas)),
    loadCharts(orgId, ids, { tv: true })
      .then((list) => list.filter((c) => opensArea(areas, chartArea(c.chart))))
      .catch(() => {
        complete = false
        return []
      }),
  ])
  if (!overview.complete) complete = false
  const rows = new Map(overview.rows.map((row) => [row.id, row]))
  const selling = shown.filter((p) => rows.get(p.id)?.money)
  const payments =
    selling.length > 0
      ? await loadLatestPayments(orgId, selling).catch(() => {
          complete = false
          return []
        })
      : null
  const live = strip.items.filter((item) => item.showAt <= now.getTime())
  const emergencies = live.filter((item) => !item.signal)
  const signals = live.filter((item) => item.signal)

  const tiles: TvTile[] = shown.map((product) => {
    const own = monitors.filter((m) => m.project_id === product.id && !m.paused)
    const emergency =
      emergencies
        .filter((item) => item.projectId === product.id)
        .sort((a, b) => a.startedAt - b.startedAt)[0] ?? null
    const signal = signals.find((item) => item.projectId === product.id) ?? null
    const a = activity.get(product.id) ?? null
    const row = rows.get(product.id)
    const values: TvTile['values'] = {}
    for (const m of settings.metrics) {
      if (!opensArea(areas, METRIC_AREA[m])) continue
      const v = VALUE[m](a, row)
      if (v !== undefined) values[m] = v
    }
    return {
      id: product.id,
      name: product.name,
      status: worstStatus(own.map((m) => m.status)),
      emergency,
      signal,
      pinned: Boolean(emergency || signal),
      activity: a,
      values,
      maintenance: maintenanceOf(product.id),
    }
  })
  // Down products first, then signals, then the busiest.
  tiles.sort(
    (a, b) =>
      Number(Boolean(b.emergency)) - Number(Boolean(a.emergency)) ||
      Number(Boolean(b.signal)) - Number(Boolean(a.signal)) ||
      (b.activity?.visitorsNow ?? -1) - (a.activity?.visitorsNow ?? -1) ||
      a.name.localeCompare(b.name),
  )

  return {
    title,
    timeZone: org.timeZone,
    currency: org.currency,
    serverNow: now.getTime(),
    tiles,
    charts: charts.map(({ chart, ...data }) => ({
      id: chart.id,
      name: chart.name,
      product: shown.find((p) => p.id === chart.projectId)?.name ?? '',
      display: chart.display,
      measure: chart.measure,
      property: chart.property,
      period: chart.period,
      total: data.total,
      unit: data.unit,
      lines: data.lines.map((l) => ({
        value: l.value === undefined ? chart.subject : l.value,
        ...(l.other ? { other: true as const } : {}),
        points: l.points,
      })),
      long: data.period.span !== '24h',
      stacked: chart.source === 'event' && chart.measure !== 'people',
    })),
    emergencies,
    happened: happened
      .filter((h) => ids.includes(h.projectId))
      .map((h) => ({
        at: h.at.getTime(),
        kind: h.kind,
        incident: h.incident,
        product: h.product,
        name: h.name,
        person: h.person,
      })),
    totals: {
      money: overview.money
        ? {
            currency: overview.money.currency,
            revenue: overview.money.revenue,
            previous: overview.money.previous,
            mrr: overview.money.mrr,
          }
        : null,
      costs: overview.costs
        ? {
            currency: overview.costs.currency,
            spend: overview.costs.spend,
            previous: overview.costs.previous,
            month: overview.costs.month,
            forecast: overview.costs.forecast,
          }
        : null,
      signups: overview.signups
        ? { count: overview.signups.count, previous: overview.signups.previous }
        : null,
      errors: overview.errors
        ? {
            events: overview.errors.events,
            previous: overview.errors.previous,
            newIssues: overview.errors.newIssues,
          }
        : null,
      visitors: overview.traffic
        ? { count: overview.traffic.visitors, previous: overview.traffic.previous }
        : null,
    },
    payments:
      payments?.slice(0, 8).map((p) => ({
        key: `${p.gateway}:${p.id}`,
        product: p.product.name,
        status: p.status,
        amount: p.amount,
        currency: p.currency,
        at: p.at.getTime(),
      })) ?? null,
    online: [...activity.values()].reduce((sum, a) => sum + a.visitorsNow, 0),
    complete,
  }
}
