import {
  convertMinor,
  customerRevenueDays,
  type FxRates,
  failedSubscriptions,
  fxRates,
  getOrganizationSettings,
  listConnectionProjects,
  listConnections,
  listProjects,
  methodDays,
  mrrAt,
  mrrMovements,
  paymentKinds,
  RECOVERY_DAYS,
  revenueCohorts,
} from '@octadash/db'
import { type MoneyModel, type MoneyState, modelOf } from '@/lib/money'
import {
  addMonths,
  type CohortRow,
  type Concentration,
  cohortRows,
  concentrationOf,
  type MethodRow,
  methodRows,
  type Recovery,
  type Retention,
  recoveryOf,
  retentionOf,
} from '@/lib/money-depth'
import { dayIn, dayStart } from '@/lib/period'
import { type TrafficPeriod, trafficPeriod } from '@/lib/traffic'
import { services } from './context'
import { type AccountBalance, moneyBalances } from './money-choices'

const DAY = 86_400_000
/** Months in the cohort table, this one included. */
export const COHORT_MONTHS = 12

export interface MoneyDepthData {
  period: TrafficPeriod
  timeZone: string
  currency: string
  model: MoneyModel
  /** null with one-off sales only: nothing recurs to retain. */
  retention: Retention | null
  methods: MethodRow[]
  concentration: Concentration
  cohorts: CohortRow[]
  /** Subscriptions whose charge failed in the period and what became of them. */
  recovery: Recovery
  /** What each payment account serving these products holds at the gateway now. */
  balances: AccountBalance[]
  /** Currencies with payments but no exchange rate yet: left out. */
  unconverted: string[]
  complete: boolean
}

/**
 * Money in depth for every product (null), a group or one product: NRR, GRR,
 * ARPU and LTV from the MRR movements, fees per payment method, how much of
 * the revenue a few customers make, and revenue cohorts by month of first
 * payment. Amounts in the organization's currency, each converted at its
 * day's rate; cohorts at today's rate, so their shares only move with what
 * customers paid.
 */
export async function loadMoneyDepth(
  orgId: string,
  projectIds: string[] | null,
  state: Pick<MoneyState, 'period'>,
  now = new Date(),
): Promise<MoneyDepthData> {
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
  const thisMonth = dayIn(now, timeZone).slice(0, 7)
  const firstCohort = addMonths(thisMonth, -(COHORT_MONTHS - 1))
  const cohortSince = dayStart(`${firstCohort}-01`, timeZone)

  let complete = true
  const safe = <T>(run: () => Promise<T>, fallback: T) =>
    run().catch(() => {
      complete = false
      return fallback
    })
  const scope = { orgId, projectIds: ids, from: period.from, to: period.to }
  const serving = new Set(links.filter((l) => ids.includes(l.projectId)).map((l) => l.connectionId))
  const [rates, kinds, moved, mrr, methods, customers, cells, failing, balances] =
    await Promise.all([
      fxRates(db, `${firstCohort}-01`, dayIn(now, timeZone)),
      safe(() => paymentKinds(clickhouse, orgId, ids, new Date(now.getTime() - 365 * DAY)), []),
      safe(() => mrrMovements(clickhouse, orgId, ids, [{ from: period.from, to: end }]), []),
      safe(() => mrrAt(clickhouse, orgId, ids, [period.from, end]), []),
      safe(() => methodDays(clickhouse, scope, timeZone), []),
      safe(() => customerRevenueDays(clickhouse, scope, timeZone), []),
      safe(() => revenueCohorts(clickhouse, orgId, ids, cohortSince, timeZone), []),
      safe(() => failedSubscriptions(clickhouse, scope), []),
      moneyBalances(connections.filter((c) => serving.has(c.id))),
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

  const model = modelOf(kinds)
  const sum = (key: 'start' | 'expansion' | 'contraction' | 'churn') =>
    moved.reduce((s, m) => s + convert(m[key], m.currency, today), 0)
  const at = (time: Date) => mrr.filter((p) => p.at.getTime() === time.getTime())
  const retention =
    model === 'oneOff'
      ? null
      : retentionOf({
          start: sum('start'),
          expansion: sum('expansion'),
          contraction: sum('contraction'),
          churn: sum('churn'),
          churned: moved.reduce((n, m) => n + m.customers.churned, 0),
          customersStart: at(period.from).reduce((n, p) => n + p.customers, 0),
          customersEnd: at(end).reduce((n, p) => n + p.customers, 0),
          mrrEnd: at(end).reduce((s, p) => s + convert(p.mrr, p.currency, today), 0),
          from: period.from,
          to: end,
        })

  const perCustomer = new Map<string, number>()
  for (const c of customers) {
    const key = `${c.connectionId}:${c.customer}`
    perCustomer.set(key, (perCustomer.get(key) ?? 0) + convert(c.amount, c.currency, c.day))
  }

  const cohorts: string[] = []
  for (let i = 0; i < COHORT_MONTHS; i++) cohorts.push(addMonths(firstCohort, i))

  return {
    period,
    timeZone,
    currency,
    model,
    retention,
    methods: methodRows(
      methods.map((m) => ({
        method: m.method,
        count: m.count,
        withFee: m.withFee,
        paid: convert(m.paid, m.currency, m.day),
        refunded: convert(m.refunded, m.currency, m.day),
        fee: convert(m.fee, m.currency, m.day),
        paidWithFee: convert(m.paidWithFee, m.currency, m.day),
      })),
    ),
    concentration: concentrationOf([...perCustomer.values()]),
    cohorts: cohortRows(
      // One rate for every month, so an exchange move never reads as customers paying more or less.
      cells.map((c) => ({ ...c, amount: convert(c.amount, c.currency, today) })),
      cohorts,
      thisMonth,
    ),
    recovery: recoveryOf(
      failing.map((f) => ({
        failedAt: f.failedAt,
        recoveredAt: f.recoveredAt,
        amount: convert(f.amount, f.currency, dayIn(f.failedAt, timeZone)),
        recovered: f.recoveredAt
          ? convert(f.recovered, f.currency, dayIn(f.recoveredAt, timeZone))
          : 0,
      })),
      now,
      RECOVERY_DAYS,
    ),
    balances,
    unconverted: [...unconverted],
    complete,
  }
}
