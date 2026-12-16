import {
  getOrganizationSettings,
  listGroups,
  listMembers,
  listProjects,
  listResponseRows,
  type ResponseRow,
  type ResponseStats,
  responseBy,
  responseStats,
} from '@octadash/db'
import { type PeriodChoice, type Range, resolveChoice } from '@/lib/period'
import { services } from './context'

/** The incidents page opens on the last 30 days: a week rarely has enough to compare. */
export const INCIDENTS_DEFAULT = '30d' as const

export interface Split<K> {
  key: K
  name: string
  stats: ResponseStats
}

export interface IncidentsData {
  period: Range
  timeZone: string
  rows: ResponseRow[]
  totals: ResponseStats
  /** The products the page covers, for the "Open an incident" dialog. */
  products: { id: string; name: string; slug: string }[]
  byProduct: Split<string>[]
  /** Only for every product: each group the products belong to. */
  byGroup: Split<string>[]
  /** Who took them first; null key for the ones nobody took. */
  byPerson: Split<string | null>[]
  byLevel: Split<'emergency' | 'signal'>[]
  names: { products: Map<string, { name: string; slug: string }>; people: Map<string, string> }
}

/**
 * Incidents of some products (null: every one) that started in the period,
 * with MTTA and MTTR overall and split by product, group, person and severity.
 */
export async function loadIncidents(
  orgId: string,
  projectIds: string[] | null,
  choice: PeriodChoice,
  now = new Date(),
): Promise<IncidentsData> {
  const { db } = services()
  const [settings, projects, groups, members] = await Promise.all([
    getOrganizationSettings(db, orgId),
    listProjects(db, orgId),
    projectIds === null ? listGroups(db, orgId) : Promise.resolve([]),
    listMembers(db, orgId),
  ])
  const timeZone = settings.timeZone
  const period = resolveChoice(choice, now, timeZone)
  const shown = projects.filter((p) => projectIds === null || projectIds.includes(p.id))
  const rows = await listResponseRows(
    db,
    orgId,
    shown.map((p) => p.id),
    period.from,
    period.to,
  )
  const productNames = new Map(shown.map((p) => [p.id, { name: p.name, slug: p.slug }]))
  const people = new Map(members.map((m) => [m.userId, m.name]))
  const groupsOf = new Map<string, string[]>()
  for (const g of groups) {
    for (const id of g.project_ids) groupsOf.set(id, [...(groupsOf.get(id) ?? []), g.id])
  }
  const groupNames = new Map(groups.map((g) => [g.id, g.name]))
  return {
    period,
    timeZone,
    rows,
    totals: responseStats(rows),
    products: shown.map((p) => ({ id: p.id, name: p.name, slug: p.slug })),
    byProduct: responseBy(rows, (r) => [r.project_id]).map((s) => ({
      ...s,
      name: productNames.get(s.key)?.name ?? '?',
    })),
    byGroup: responseBy(rows, (r) => groupsOf.get(r.project_id) ?? []).map((s) => ({
      ...s,
      name: groupNames.get(s.key) ?? '?',
    })),
    byPerson: responseBy(rows, (r) => [r.took_by]).map((s) => ({
      ...s,
      name: s.key === null ? '' : (people.get(s.key) ?? ''),
    })),
    byLevel: responseBy(rows, (r) => [r.level]).map((s) => ({ ...s, name: s.key })),
    names: { products: productNames, people },
  }
}
