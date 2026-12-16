import {
  covers,
  findPublicStatusPage,
  getOrganizationSettings,
  getStatusPage,
  listMaintenance,
  listStatusIncidents,
  STATUS_HISTORY_DAYS,
  type StatusDay,
  type StatusImpact,
  type StatusPageLocale,
  type StatusState,
  statusDays,
  statusPagesForProject,
} from '@octadash/db'
import {
  type ComponentState,
  componentState,
  type DayState,
  dayState,
  lastDays,
  type OverallState,
  overallState,
  touchesDay,
  uptimeShare,
} from '@/lib/status-page'
import { services } from './context'

/**
 * Everything a public status page shows, and nothing more: names the owner
 * chose, states, daily bars, what people wrote and the maintenance windows.
 * No monitor id, URL, error or emergency reaches it.
 */
export interface PublicStatus {
  slug: string
  title: string
  intro: string | null
  locale: StatusPageLocale
  timeZone: string
  published: boolean
  overall: OverallState
  /** False when the bars could not be read; states still show. */
  complete: boolean
  sections: {
    name: string
    components: {
      name: string
      state: ComponentState
      /** Over the days with checks; null with none. */
      uptime: number | null
      days: { day: string; state: DayState; checks: number; downs: number }[]
      /** Until when, when it is under maintenance. */
      maintenanceUntil: Date | null
    }[]
  }[]
  incidents: {
    title: string
    impact: StatusImpact
    state: StatusState
    startedAt: Date
    resolvedAt: Date | null
    components: string[]
    updates: { state: StatusState; body: string; at: Date }[]
  }[]
  maintenance: {
    title: string
    body: string | null
    startsAt: Date
    endsAt: Date
    repeat: 'daily' | 'weekly' | null
    components: string[]
  }[]
  /** E-mail updates: the systems one can choose, in page order; null when the page takes no subscribers. */
  subscribe: { systems: { section: string; name: string }[] } | null
  generatedAt: Date
}

/** Pages are cached this long per panel process: a busy outage reads the database once. */
const CACHE_MS = 30_000
const cache = new Map<string, { at: number; data: PublicStatus | null }>()

/** A change made in this process shows on its public pages at once. */
export function forgetPublicStatus() {
  cache.clear()
}

/**
 * A published page by its path or its own domain, or null. `unpublished`
 * also finds a draft, for its own members; a draft is never cached.
 */
export async function loadPublicStatus(
  by: { slug: string } | { domain: string },
  options: { unpublished?: boolean; orgIds?: string[] } = {},
  now = new Date(),
): Promise<PublicStatus | null> {
  const key = 'slug' in by ? `s:${by.slug}` : `d:${by.domain}`
  const hit = cache.get(key)
  if (!options.unpublished && hit && now.getTime() - hit.at < CACHE_MS) return hit.data
  const data = await readStatus(by, options, now)
  if (!options.unpublished) {
    if (cache.size > 1000) cache.clear()
    cache.set(key, { at: now.getTime(), data })
  }
  return data
}

async function readStatus(
  by: { slug: string } | { domain: string },
  options: { unpublished?: boolean; orgIds?: string[] },
  now: Date,
): Promise<PublicStatus | null> {
  const { db, clickhouse } = services()
  const found = await findPublicStatusPage(db, by, { unpublished: options.unpublished })
  if (!found) return null
  const { page, components } = found
  // A draft shows only to members of its organization.
  if (!page.published && !options.orgIds?.includes(page.org_id)) return null
  const settings = await getOrganizationSettings(db, page.org_id)
  const timeZone = settings.timeZone
  const days = lastDays(now, timeZone, STATUS_HISTORY_DAYS)
  const from = new Date(new Date(`${days[0]}T00:00:00Z`).getTime() - 86_400_000)
  const since = new Date(now.getTime() - STATUS_HISTORY_DAYS * 86_400_000)
  const monitorIds = components.map((c) => c.monitor_id)
  const projectIds = [...new Set(components.map((c) => c.project_id))]
  const [incidents, windows] = await Promise.all([
    listStatusIncidents(db, page.org_id, { id: page.id, monitorIds }, since),
    listMaintenance(db, page.org_id, { since: from, projectIds }),
  ])

  // What each window covers among the components.
  const coveredBy = windows.map((w) => ({
    window: w,
    monitors: components
      .filter((c) => covers(w.targets, c.project_id, c.monitor_id))
      .map((c) => c.monitor_id),
  }))
  const skip = coveredBy.flatMap(({ window, monitors }) =>
    monitors.map((monitorId) => ({ monitorId, from: window.startsAt, to: window.endsAt })),
  )

  let complete = true
  const byMonitor = await statusDays(
    clickhouse,
    page.org_id,
    monitorIds,
    { from, to: now, timeZone },
    skip,
  ).catch(() => {
    complete = false
    return new Map<string, StatusDay[]>()
  })

  const nameOf = new Map(components.map((c) => [c.monitor_id, c.name]))
  const sections: PublicStatus['sections'] = []
  for (const c of components) {
    const own = coveredBy.filter((w) => w.monitors.includes(c.monitor_id))
    const active = own.find((w) => w.window.startsAt <= now && now < w.window.endsAt)
    const found = new Map((byMonitor.get(c.monitor_id) ?? []).map((d) => [d.day, d]))
    const shown = days.map((day) => {
      const d = found.get(day)
      const planned = own.some((w) =>
        touchesDay(day, { from: w.window.startsAt, to: w.window.endsAt }, timeZone),
      )
      return {
        day,
        state: dayState(d, planned),
        checks: d?.checks ?? 0,
        downs: d?.downs ?? 0,
      }
    })
    const component = {
      name: c.name,
      state: componentState({
        status: c.status,
        paused: c.paused,
        inMaintenance: Boolean(active),
      }),
      uptime: uptimeShare(days.map((day) => found.get(day))),
      days: shown,
      maintenanceUntil: active ? active.window.endsAt : null,
    }
    const section = sections.find((s) => s.name === c.section)
    if (section) section.components.push(component)
    else sections.push({ name: c.section, components: [component] })
  }

  const open = incidents.filter((i) => !i.resolvedAt)
  return {
    slug: page.slug,
    title: page.title,
    intro: page.intro,
    locale: page.locale,
    timeZone,
    published: page.published,
    complete,
    overall: overallState(
      sections.flatMap((s) => s.components.map((c) => c.state)),
      open.map((i) => i.impact),
    ),
    sections,
    incidents: incidents.map((i) => ({
      title: i.title,
      impact: i.impact,
      state: i.state,
      startedAt: i.startedAt,
      resolvedAt: i.resolvedAt,
      // Only the names this page shows: a monitor of another page stays out.
      components: i.monitorIds.flatMap((id) => {
        const name = nameOf.get(id)
        return name ? [name] : []
      }),
      updates: i.updates.map((u) => ({ state: u.state, body: u.body, at: u.at })),
    })),
    maintenance: coveredBy
      .filter((w) => w.monitors.length > 0)
      .map(({ window, monitors }) => ({
        title: window.title,
        body: window.body,
        startsAt: window.startsAt,
        endsAt: window.endsAt,
        repeat: window.repeat,
        components: monitors.flatMap((id) => {
          const name = nameOf.get(id)
          return name ? [name] : []
        }),
      })),
    // Systems by position, never by monitor id: the form sends the position back.
    subscribe:
      page.published && page.email_channel_id
        ? { systems: components.map((c) => ({ section: c.section, name: c.name })) }
        : null,
    generatedAt: now,
  }
}

/**
 * The status pages a product's emergency can be written on: the product's
 * own and those of its groups, each with the systems it shows.
 */
export async function incidentPagesFor(orgId: string, projectId: string) {
  const { db } = services()
  const pages = await statusPagesForProject(db, orgId, projectId)
  const details = await Promise.all(pages.map((p) => getStatusPage(db, orgId, p.id)))
  return details.flatMap((page) =>
    page
      ? [
          {
            id: page.id,
            title: page.title,
            components: page.components.map((c) => ({ monitorId: c.monitor_id, name: c.name })),
          },
        ]
      : [],
  )
}
