import {
  type CreditHolder,
  type CreditTotals,
  creditStats,
  getOrganizationSettings,
  listProjects,
} from '@octadash/db'
import type { MoneyState } from '@/lib/money'
import { type TrafficPeriod, trafficPeriod } from '@/lib/traffic'
import { services } from './context'

export interface MoneyCreditsData {
  period: TrafficPeriod
  /** Every product in scope together; null when no product reports credits. */
  totals: Omit<CreditTotals, 'projectId'> | null
  byProduct: (CreditTotals & { name: string; slug: string })[]
  holders: (CreditHolder & { product: { name: string; slug: string } })[]
  complete: boolean
}

/**
 * Credits the apps report on their events ($credits_used, $credits_added,
 * $credits_left), for every product (null), a group or one product.
 */
export async function loadMoneyCredits(
  orgId: string,
  projectIds: string[] | null,
  state: Pick<MoneyState, 'period'>,
  now = new Date(),
): Promise<MoneyCreditsData> {
  const { db, clickhouse } = services()
  const [settings, allProjects] = await Promise.all([
    getOrganizationSettings(db, orgId),
    listProjects(db, orgId),
  ])
  const period = trafficPeriod(state.period, now, settings.timeZone)
  const projects = allProjects.filter((p) => projectIds === null || projectIds.includes(p.id))
  let complete = true
  const read = await creditStats(
    clickhouse,
    { orgId, projectIds: projects.map((p) => p.id), from: period.from, to: period.to },
    now,
  ).catch(() => {
    complete = false
    return { totals: [], holders: [] }
  })
  const byId = new Map(projects.map((p) => [p.id, p]))
  const named = (id: string) => ({ name: byId.get(id)?.name ?? '', slug: byId.get(id)?.slug ?? '' })
  const sum = (key: keyof Omit<CreditTotals, 'projectId'>) =>
    read.totals.reduce((s, t) => s + t[key], 0)
  return {
    period,
    totals:
      read.totals.length === 0
        ? null
        : {
            used: sum('used'),
            added: sum('added'),
            spenders: sum('spenders'),
            left: sum('left'),
            holders: sum('holders'),
            out: sum('out'),
            low: sum('low'),
          },
    byProduct: read.totals
      .map((t) => ({ ...t, ...named(t.projectId) }))
      .sort((a, b) => b.used - a.used),
    holders: read.holders.map((h) => ({ ...h, product: named(h.projectId) })),
    complete,
  }
}
