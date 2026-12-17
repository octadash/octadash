import {
  type BreakdownDimension,
  type ConnectionRow,
  cancellationReasons,
  convertMinor,
  type FxRates,
  fxRates,
  getOrganizationSettings,
  listConnectionProjects,
  listConnections,
  listProjects,
  type MrrSlice,
  mrrBreakdown,
  revenueBreakdown,
} from '@octadash/db'
import { moneyGateway } from '@octadash/integrations'
import type { MoneyState } from '@/lib/money'
import {
  type BreakdownRow,
  breakdownRows,
  type CancellationRow,
  cancellationRows,
} from '@/lib/money-breakdown'
import { dayIn } from '@/lib/period'
import { type TrafficPeriod, trafficPeriod } from '@/lib/traffic'
import { services } from './context'
import { moneyChoices } from './money-choices'

export const BREAKDOWN_DIMENSIONS: BreakdownDimension[] = ['plan', 'country', 'channel']

export interface MoneyBreakdownData {
  period: TrafficPeriod
  currency: string
  /** When the MRR column is read: the period's end, or now when it has not ended. */
  mrrAt: Date
  plan: BreakdownRow[]
  country: BreakdownRow[]
  channel: BreakdownRow[]
  /** Names of the gateways' plans, by account and plan id; ids not here show as they are. */
  planNames: Record<string, string>
  /** Subscriptions that ended in the period, by reason. */
  cancellations: { total: number; mrr: number; rows: CancellationRow[] }
  /** Currencies with payments but no exchange rate yet: left out. */
  unconverted: string[]
  complete: boolean
}

/** Plan names per account, kept a few minutes: a gateway is not asked on every page view. */
const NAMES_FOR_MS = 10 * 60_000
const names = new Map<string, { at: number; names: Map<string, string> }>()

async function planNamesOf(row: ConnectionRow, now: number): Promise<Map<string, string>> {
  const kept = names.get(row.id)
  if (kept && now - kept.at < NAMES_FOR_MS) return kept.names
  const gateway = moneyGateway(row.integration)
  if (!gateway?.hasProducts) return new Map()
  const { products } = await moneyChoices(row, { products: true })
  // When the gateway does not answer, keep what was known and try again later.
  if (!products) return kept?.names ?? new Map()
  const map = new Map(products.map((p) => [p.id, p.name]))
  names.set(row.id, { at: now, names: map })
  return map
}

/**
 * Revenue and MRR by plan, country and channel, and why subscriptions ended,
 * for every product (null), a group or one product. Amounts in the
 * organization's currency, each payment converted at its day's rate and MRR
 * at today's.
 */
export async function loadMoneyBreakdown(
  orgId: string,
  projectIds: string[] | null,
  state: Pick<MoneyState, 'period'>,
  now = new Date(),
): Promise<MoneyBreakdownData> {
  const { db, clickhouse } = services()
  const [settings, allProjects, links, connections] = await Promise.all([
    getOrganizationSettings(db, orgId),
    listProjects(db, orgId),
    listConnectionProjects(db, orgId),
    listConnections(db, orgId),
  ])
  const { timeZone, currency } = settings
  const period = trafficPeriod(state.period, now, timeZone)
  const ids = allProjects
    .filter((p) => projectIds === null || projectIds.includes(p.id))
    .map((p) => p.id)
  const end = new Date(Math.min(period.to.getTime(), now.getTime()))
  const scope = { orgId, projectIds: ids, from: period.from, to: period.to }
  const serving = new Set(links.filter((l) => ids.includes(l.projectId)).map((l) => l.connectionId))

  let complete = true
  const safe = <T>(run: () => Promise<T>, fallback: T) =>
    run().catch(() => {
      complete = false
      return fallback
    })
  const none = { days: [], customers: [] }
  const [rates, byPlan, byCountry, byChannel, slices, reasons, planNames] = await Promise.all([
    fxRates(db, dayIn(period.from, timeZone), dayIn(now, timeZone)),
    safe(() => revenueBreakdown(clickhouse, scope, timeZone, 'plan'), none),
    safe(() => revenueBreakdown(clickhouse, scope, timeZone, 'country'), none),
    safe(() => revenueBreakdown(clickhouse, scope, timeZone, 'channel'), none),
    safe(() => mrrBreakdown(clickhouse, orgId, ids, end), [] as MrrSlice[]),
    safe(() => cancellationReasons(clickhouse, scope), []),
    Promise.all(
      connections
        .filter((c) => serving.has(c.id))
        .map(async (c) => {
          const map = await planNamesOf(c, now.getTime()).catch(() => new Map<string, string>())
          return [...map].map(([id, name]) => [`${c.id}:${id}`, name] as const)
        }),
    ),
  ])

  const today = dayIn(now, timeZone)
  const unconverted = new Set<string>()
  const convert = (amount: number, from: string, day: string, table: FxRates = rates) => {
    const value = convertMinor(amount, from, currency, day, table)
    if (value === null) {
      if (amount !== 0) unconverted.add(from)
      return 0
    }
    return value
  }

  const rowsOf = (
    read: Awaited<ReturnType<typeof revenueBreakdown>>,
    keyOf: (s: MrrSlice) => { key: string; connectionId: string },
  ) =>
    breakdownRows(
      read.days.map((d) => ({
        key: d.key,
        connectionId: d.connectionId,
        amount: convert(d.paid - d.refunded, d.currency, d.day),
      })),
      read.customers,
      slices.map((s) => ({ ...keyOf(s), mrr: convert(s.mrr, s.currency, today), count: s.count })),
    )

  return {
    period,
    currency,
    mrrAt: end,
    plan: rowsOf(byPlan, (s) => ({ key: s.plan, connectionId: s.connectionId })),
    country: rowsOf(byCountry, (s) => ({ key: s.country, connectionId: '' })),
    channel: rowsOf(byChannel, (s) => ({ key: s.channel, connectionId: '' })),
    planNames: Object.fromEntries(planNames.flat()),
    cancellations: cancellationRows(
      reasons.map((r) => ({ ...r, mrr: convert(r.mrr, r.currency, today) })),
    ),
    unconverted: [...unconverted],
    complete,
  }
}
