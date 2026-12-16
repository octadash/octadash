import {
  AI_GROUPS,
  type AiCallPaths,
  type AiDayCost,
  type AiGroup,
  type AiGroupRow,
  type AiLoop,
  type AiModelUse,
  type AiPerformance,
  type AiPromptVersion,
  type AiToolUse,
  aiByGroup,
  aiCallPaths,
  aiDayCosts,
  aiLoops,
  aiModelUse,
  aiPerformance,
  aiPromptVersions,
  aiTools,
  type CustomerCostDay,
  type CustomerRevenueDay,
  convertMinor,
  type createClickHouse,
  currencyDigits,
  customerCostDays,
  customerHash,
  customerNames,
  customerRevenueDays,
  type Db,
  type ExpenseBasis,
  fixedCostDays,
  freeTierState,
  fxRates,
  getOrganizationSettings,
  listConnections,
  listCostBudgets,
  listCostDays,
  listCostShares,
  listCostSplitHistory,
  listExpenses,
  listFixedCosts,
  listProjects,
  listUsagePrices,
  type PaymentDay,
  paymentDays,
  periodOf,
  priceFor,
  priceUsage,
  splitOn,
  termsOn,
  trafficSeriesByProduct,
  type UsageCostItem,
  type UsageDayItem,
  type UsagePrice,
  type UsagePriceTerms,
  usageCostItems,
  usageDayItems,
  usageFrom,
} from '@octadash/db'
import { type CostShare, costProvider, type SplitMode, splitCost } from '@octadash/integrations'
import {
  budgetState,
  type CostsState,
  costPeriod,
  daysBetween,
  forecastMonth,
  marginOf,
  unbilledCalls,
} from './costs'
import { expenseLedger, expenseTouches } from './expenses'
import { startOfDay } from './period'

/** The stores the costs are read from: the panel's or the worker's clients. */
export interface CostServices {
  db: Db
  clickhouse: ReturnType<typeof createClickHouse>
}

type Project = Awaited<ReturnType<typeof listProjects>>[number]

const DAY = 86_400_000

/** The provider row of the calls apps report, on the days no bill covers yet. */
export const APP_CALLS = 'app-calls'
/** The provider rows of the costs apps report with `$cost`, one per provider they name. */
export const APP_USAGE = 'app-usage'
/** The provider row of the expenses people typed in (once, installments, subscriptions). */
export const EXPENSES = 'expenses'

export interface ProductCost {
  project: { id: string; name: string; slug: string }
  cost: number
  revenue: number
  margin: number | null
  /** AI spend today against its daily average of the last 7 days, when 1.5× or more. */
  aiTimes: number | null
  /** No connection gives this product a part. */
  connected: boolean
  /** This month's forecast against the product's budget. */
  budget: 'over' | 'near' | null
  /** The product's budget and this month's forecast, in minor units; null without a budget. */
  budgetLine: { amount: number; forecast: number; warn: number } | null
}

export interface ProviderCost {
  id: string
  name: string
  /**
   * openai, anthropic, fixed, app-calls (the calls apps report, on days no bill
   * covers) or app-usage (what apps report with `$cost`, named as they name it).
   */
  provider: string
  /** "OpenAI · Main", or the name alone when it is the provider's. */
  label: string
  /** How the rest is split among the products that share it. */
  split: 'equal' | 'traffic' | 'percent'
  /** In scope, in the period. */
  amount: number
  /** How it is read: hourly, daily, monthly, yearly. */
  every: 'hour' | 'day' | 'month' | 'year'
  status: string
  syncedAt: Date | null
}

/** Model calls the products reported themselves (OpenTelemetry `gen_ai`, PostHog AI events). */
export interface AiCallsData {
  rows: (AiModelUse & { product: { name: string; slug: string } })[]
  /** US dollars at list price, or what the app sent. */
  cost: number
  calls: number
  /** Calls of models the price list does not have. */
  unpriced: number
  /**
   * Products that received calls from OpenRouter Broadcast and from the app:
   * a call without its generation id on both paths counts twice.
   */
  twoPaths: {
    product: { name: string; slug: string }
    broadcast: number
    app: number
    withoutId: number
  }[]
  /** The same calls taken apart: who and what made them, speed, tools. */
  detail: AiDetailData
}

type Named<T> = T & { product: { name: string; slug: string } }

/** Model calls by person, feature, session, agent, customer and kind; speed per model; tools. */
export interface AiDetailData {
  /** Each grouping, the most expensive first; `name` is the customer's name when known. */
  groups: Record<AiGroup, Named<AiGroupRow & { name: string | null }>[]>
  performance: Named<AiPerformance>[]
  tools: Named<AiToolUse>[]
  /** Cost, speed, errors and ratings per prompt version and model, the newest first. */
  prompts: Named<AiPromptVersion>[]
  /** Traces where an agent may be going round in circles. */
  loops: Named<AiLoop>[]
}

const EMPTY_AI_DETAIL: AiDetailData = {
  groups: Object.fromEntries(AI_GROUPS.map((g) => [g, []])) as unknown as AiDetailData['groups'],
  performance: [],
  tools: [],
  prompts: [],
  loops: [],
}

/** Puts the product, and the customer's name when known, on each row of the detail. */
function nameAiDetail(
  detail: Awaited<ReturnType<typeof loadAiDetail>>,
  projects: { id: string; name: string; slug: string }[],
  names: Map<string, string>,
): AiDetailData {
  const product = (id: string) => {
    const p = projects.find((x) => x.id === id)
    return { name: p?.name ?? '', slug: p?.slug ?? '' }
  }
  const groups = Object.fromEntries(
    AI_GROUPS.map((g) => [
      g,
      detail.groups[g].map((row) => ({
        ...row,
        product: product(row.projectId),
        name:
          g === 'customer' && row.key ? (names.get(`${row.projectId}:${row.key}`) ?? null) : null,
      })),
    ]),
  ) as unknown as AiDetailData['groups']
  return {
    groups,
    performance: detail.performance.map((row) => ({ ...row, product: product(row.projectId) })),
    tools: detail.tools.map((row) => ({ ...row, product: product(row.projectId) })),
    prompts: detail.prompts.map((row) => ({ ...row, product: product(row.projectId) })),
    loops: detail.loops.map((row) => ({ ...row, product: product(row.projectId) })),
  }
}

/** Loads the detail of the AI calls; each part that fails comes back empty. */
async function loadAiDetail(
  clickhouse: Parameters<typeof aiByGroup>[0],
  scope: Parameters<typeof aiByGroup>[1],
  safe: <T>(run: () => Promise<T>, fallback: T) => Promise<T>,
): Promise<{
  groups: Record<AiGroup, AiGroupRow[]>
  performance: AiPerformance[]
  tools: AiToolUse[]
  prompts: AiPromptVersion[]
  loops: AiLoop[]
}> {
  const [grouped, performance, tools, prompts, loops] = await Promise.all([
    Promise.all(
      AI_GROUPS.map((group) => safe(() => aiByGroup(clickhouse, scope, group), [] as AiGroupRow[])),
    ),
    safe(() => aiPerformance(clickhouse, scope), [] as AiPerformance[]),
    safe(() => aiTools(clickhouse, scope), [] as AiToolUse[]),
    safe(() => aiPromptVersions(clickhouse, scope), [] as AiPromptVersion[]),
    safe(() => aiLoops(clickhouse, scope), [] as AiLoop[]),
  ])
  const groups = Object.fromEntries(AI_GROUPS.map((g, i) => [g, grouped[i] ?? []])) as Record<
    AiGroup,
    AiGroupRow[]
  >
  return { groups, performance, tools, prompts, loops }
}

/** One product's use of one provider's item in the period. */
export interface UsageRow extends UsageCostItem {
  product: { name: string; slug: string }
  /** At list price, in minor units of the organization's currency. */
  list: number
  /** After the free tier: what the provider charges. */
  cost: number
  /** Units the free tier covered. */
  freeUnits: number
  /** Units sent without an amount that no unit price prices. */
  noPrice: number
}

/** A price and free tier set in Costs, and how much of it the current period spent. */
export interface FreeTier {
  id: string
  provider: string
  item: string
  account: string
  /** Products sharing the provider account; empty: every product. */
  products: { id: string; name: string; slug: string }[]
  terms: UsagePriceTerms
  /** Earlier terms, newest first. */
  history: UsagePriceTerms[]
  period: { from: string; to: string }
  used: number
  freeUsed: number
  /** Minor units of the organization's currency. */
  credit: number
  creditUsed: number
  list: number
  cost: number
  percent: number | null
  state: 'near' | 'over' | null
}

/** Usage costs the products reported with `$cost` events, per provider and item. */
export interface UsageData {
  rows: UsageRow[]
  events: number
  /** In the period, in minor units of the organization's currency. */
  list: number
  cost: number
  /** The prices and free tiers that cover the products in scope. */
  freeTiers: FreeTier[]
}

/** One customer of one product: what it paid and what the apps reported it cost. */
export interface CustomerCost {
  product: { id: string; name: string; slug: string }
  /** The app's customer id, as it sent it (the gateway's id when it matches revenue). */
  id: string
  /** The `$customer_name` the app sent, if any. */
  name: string | null
  revenue: number
  cost: number
  /** Revenue less cost, in minor units of the organization's currency. */
  profit: number
  margin: number | null
}

/** One product's month (projectId null: the organization's, no product's). */
export interface MonthLine {
  month: string
  projectId: string | null
  /** Every cost with this product's part: providers, apps' reports, expenses. */
  cost: number
  /** Taxes typed in as expenses for the month (category tax). */
  tax: number
  /** Charged and paid, refunds and gateway fees, from Money. */
  gross: number
  refunded: number
  fee: number
}

export interface CostsOptions {
  /** Only what Result needs: no customers, AI calls table, usage table or previous period. */
  lite?: boolean
  /**
   * Only the totals the Overview shows (spend, previous period, margin, this
   * month, AI): like `lite` but with the previous period, so no customers, AI
   * calls tables or usage table.
   */
  summary?: boolean
  /** The day an expense counts on; paid by default. */
  basis?: ExpenseBasis
  /** Adds `months`, the period month by month per product. */
  months?: boolean
  /**
   * Accounts: these customers get their revenue even when no app reported a
   * cost for them, and `customers` holds exactly them (every one, no cap).
   */
  customers?: string[]
}

export interface CostsData {
  timeZone: string
  currency: string
  projects: Project[]
  /** Products in scope with a part of some cost. */
  connected: number
  /** Expenses typed in that give the scope a part (or every expense, for every product). */
  expenses: number
  /** In the period: the expenses of the organization and no product's. Only for every product. */
  general: number
  period: { from: string; to: string; previous: { from: string; to: string } }
  totals: { spend: number; revenue: number; margin: number | null }
  previous: { spend: number; margin: number | null }
  month: {
    spent: number
    forecast: number
    /** The budgets of the products in scope, against the forecast of those products. */
    budget: {
      amount: number
      forecast: number
      /** Percent of the budget at which the forecast warns, weighted by budget. */
      warn: number
      products: number
      /** Every product with a cost has a budget, so the totals compare. */
      all: boolean
    } | null
  }
  ai: {
    /** AI spend in the period and the one before: bills, or the calls apps report on days no bill covers. */
    period: number
    previous: number
    today: number
    average: number
    /** The product furthest above its own AI average today. */
    top: { name: string; times: number } | null
  }
  series: { day: string; spend: number }[]
  previousSeries: { day: string; spend: number }[]
  byProduct: ProductCost[]
  byProvider: ProviderCost[]
  aiCalls: AiCallsData
  usage: UsageData
  /** Customers the apps named, the least profitable first; at most 100. */
  customers: CustomerCost[]
  /** All customers named in the period, beyond the 100 listed. */
  customerCount: number
  /** With `months`: each product's months, and the organization's (projectId null). */
  months: MonthLine[]
  /** Each expense's part in scope in the period (general too, for every product). */
  expenseParts: { expenseId: string; amount: number }[]
  unconverted: string[]
  complete: boolean
}

const dayOf = (date: Date, timeZone: string) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date)

/**
 * Everything the Costs page shows. Each provider's day is divided between
 * products by the connection's shares and split, then converted into the
 * organization's currency at that day's rate.
 */
export async function loadCostsWith(
  { db, clickhouse }: CostServices,
  orgId: string,
  projectIds: string[] | null,
  state: CostsState,
  now = new Date(),
  options: CostsOptions = {},
): Promise<CostsData> {
  const lite = options.lite === true
  // Tables nobody shows when only the totals are asked for.
  const tables = !lite && options.summary !== true
  const [settings, allProjects, connections, shares, history, fixed, budgets, prices, expenses] =
    await Promise.all([
      getOrganizationSettings(db, orgId),
      listProjects(db, orgId),
      listConnections(db, orgId),
      listCostShares(db, orgId),
      listCostSplitHistory(db, orgId),
      listFixedCosts(db, orgId),
      listCostBudgets(db, orgId),
      listUsagePrices(db, orgId),
      listExpenses(db, orgId),
    ])
  const { timeZone, currency } = settings
  const today = dayOf(now, timeZone)
  const period = costPeriod(state.period, today)
  const month = costPeriod({ id: 'month' }, today)
  const weekFrom = new Date(Date.parse(`${today}T00:00:00Z`) - 7 * DAY).toISOString().slice(0, 10)
  const yesterday = new Date(Date.parse(`${today}T00:00:00Z`) - DAY).toISOString().slice(0, 10)
  const from = lite
    ? period.from
    : ([period.previous.from, month.from, weekFrom].sort()[0] as string)
  // A free tier is spent from the first day of its period, which can start
  // before the days shown; and by every product sharing the provider account.
  const usageStart = usageFrom(prices, from)

  const projects = allProjects.filter((p) => projectIds === null || projectIds.includes(p.id))
  const inScope = new Set(projects.map((p) => p.id))
  const costConnections = connections.filter(
    (c) => c.integration === 'fixed' || costProvider(c.integration),
  )
  const sharesOf = new Map<string, CostShare[]>()
  for (const s of shares) {
    const list = sharesOf.get(s.connectionId) ?? []
    list.push(s)
    sharesOf.set(s.connectionId, list)
  }
  // Each connection's division day by day: a change holds from its day on.
  const versionsOf = new Map<string, typeof history>()
  for (const v of history) {
    const list = versionsOf.get(v.connectionId) ?? []
    list.push(v)
    versionsOf.set(v.connectionId, list)
  }
  const divisionOn = (connectionId: string, day: string) => {
    const version = splitOn(versionsOf.get(connectionId) ?? [], day)
    if (version) return { split: version.split as SplitMode, shares: version.shares as CostShare[] }
    return {
      split: (costConnections.find((c) => c.id === connectionId)?.split ?? 'equal') as SplitMode,
      shares: sharesOf.get(connectionId) ?? [],
    }
  }
  const usesTraffic =
    costConnections.some((c) => c.split === 'traffic') ||
    history.some((v) => v.split === 'traffic') ||
    expenses.some((e) => e.split === 'traffic' && (e.owner === 'products' || e.owner === 'all'))
  const usesRevenue = expenses.some(
    (e) => e.split === 'revenue' && (e.owner === 'products' || e.owner === 'all'),
  )

  let complete = true
  const safe = <T>(run: () => Promise<T>, fallback: T) =>
    run().catch(() => {
      complete = false
      return fallback
    })
  const ids = projects.map((p) => p.id)
  // Days are the organisation's days: a payment at 21:18 in São Paulo on the
  // 28th is past midnight UTC and still belongs to the 28th.
  const dayStart = (day: string) => startOfDay(new Date(`${day}T12:00:00Z`), timeZone)
  const dayEnd = (day: string) =>
    startOfDay(new Date(Date.parse(`${day}T12:00:00Z`) + DAY), timeZone)
  const periodDates = (a: string, b: string) => ({
    orgId,
    projectIds: ids,
    from: dayStart(a),
    to: dayEnd(b),
  })
  const periodScope = {
    orgId,
    projectIds: ids,
    from: startOfDay(new Date(`${period.from}T12:00:00Z`), timeZone),
    to: now,
  }
  const [
    rates,
    days,
    traffic,
    revenueNow,
    revenueBefore,
    aiUse,
    aiPaths,
    aiDays,
    usageDays,
    usageItems,
    customerCosts,
    customerRevenue,
    names,
    monthRevenue,
    aiDetail,
  ] = await Promise.all([
    fxRates(db, usageStart, today),
    listCostDays(db, orgId, from, today),
    usesTraffic
      ? safe(
          () =>
            trafficSeriesByProduct(
              clickhouse,
              {
                orgId,
                projectIds: null,
                from: dayStart(from),
                to: now,
                timeZone,
              },
              'day',
            ),
          new Map(),
        )
      : Promise.resolve(new Map()),
    safe(
      () => paymentDays(clickhouse, periodDates(period.from, period.to), timeZone),
      [] as PaymentDay[],
    ),
    lite
      ? Promise.resolve([] as PaymentDay[])
      : safe(
          () =>
            paymentDays(
              clickhouse,
              periodDates(period.previous.from, period.previous.to),
              timeZone,
            ),
          [] as PaymentDay[],
        ),
    !tables
      ? Promise.resolve([] as AiModelUse[])
      : safe(
          () =>
            aiModelUse(clickhouse, {
              orgId,
              projectIds: ids,
              from: startOfDay(new Date(`${period.from}T12:00:00Z`), timeZone),
              to: now,
            }),
          [] as AiModelUse[],
        ),
    !tables
      ? Promise.resolve([] as AiCallPaths[])
      : safe(
          () =>
            aiCallPaths(clickhouse, {
              orgId,
              projectIds: ids,
              from: startOfDay(new Date(`${period.from}T12:00:00Z`), timeZone),
              to: now,
            }),
          [] as AiCallPaths[],
        ),
    safe(
      () =>
        aiDayCosts(
          clickhouse,
          {
            orgId,
            projectIds: ids,
            from: startOfDay(new Date(`${from}T12:00:00Z`), timeZone),
            to: now,
          },
          timeZone,
        ),
      [] as AiDayCost[],
    ),
    safe(
      () =>
        usageDayItems(
          clickhouse,
          {
            orgId,
            projectIds: allProjects.map((p) => p.id),
            from: startOfDay(new Date(`${usageStart}T12:00:00Z`), timeZone),
            to: now,
          },
          timeZone,
        ),
      [] as UsageDayItem[],
    ),
    !tables
      ? Promise.resolve([] as UsageCostItem[])
      : safe(() => usageCostItems(clickhouse, periodScope), [] as UsageCostItem[]),
    !tables
      ? Promise.resolve([] as CustomerCostDay[])
      : safe(() => customerCostDays(clickhouse, periodScope, timeZone), [] as CustomerCostDay[]),
    !tables
      ? Promise.resolve([] as CustomerRevenueDay[])
      : safe(
          () => customerRevenueDays(clickhouse, periodDates(period.from, period.to), timeZone),
          [] as CustomerRevenueDay[],
        ),
    !tables
      ? Promise.resolve(new Map<string, string>())
      : safe(() => customerNames(clickhouse, periodScope), new Map<string, string>()),
    usesRevenue
      ? safe(
          () =>
            paymentDays(
              clickhouse,
              {
                orgId,
                projectIds: allProjects.map((p) => p.id),
                from: dayStart(`${from.slice(0, 7)}-01`),
                to: now,
              },
              timeZone,
            ),
          [] as PaymentDay[],
        )
      : Promise.resolve([] as PaymentDay[]),
    tables ? loadAiDetail(clickhouse, periodScope, safe) : Promise.resolve(null),
  ])

  const visitors = new Map<string, Map<string, number>>()
  for (const [projectId, points] of traffic as Map<string, { at: Date; visitors: number }[]>) {
    for (const point of points) {
      const day = dayOf(point.at, timeZone)
      const byProduct = visitors.get(day) ?? new Map<string, number>()
      byProduct.set(projectId, point.visitors)
      visitors.set(day, byProduct)
    }
  }

  const unconverted = new Set<string>()
  const convert = (amount: number, from: string, day: string, exact = false) => {
    const value = convertMinor(amount, from, currency, day, rates, exact)
    if (value === null) {
      if (amount !== 0) unconverted.add(from)
      return 0
    }
    return value
  }

  // Every cost row as it lands: connection, day, product (or null), amount in the org currency.
  interface Landed {
    connectionId: string
    day: string
    projectId: string | null
    amount: number
    /** An expense of the organization, not one no product took. */
    general?: boolean
  }
  const landed: Landed[] = []
  const land = (connectionId: string, day: string, tag: string, amount: number, from: string) => {
    const value = convert(amount, from, day)
    if (!value) return
    const division = divisionOn(connectionId, day)
    const parts = splitCost(
      { tag, amount: value },
      division.shares,
      division.split,
      visitors.get(day),
    )
    let given = 0
    for (const [projectId, part] of parts) {
      landed.push({ connectionId, day, projectId, amount: part })
      given += part
    }
    if (value - given > 0.0001)
      landed.push({ connectionId, day, projectId: null, amount: value - given })
  }
  const known = new Set(costConnections.map((c) => c.id))
  for (const row of days)
    if (known.has(row.connectionId))
      land(row.connectionId, row.day, row.tag, row.amount, row.currency)
  for (const bill of fixed) {
    if (!known.has(bill.connectionId)) continue
    for (const d of fixedCostDays(bill, from, today))
      land(bill.connectionId, d.day, '', d.amount, bill.currency)
  }

  const isAi = (connectionId: string) =>
    connectionId === APP_CALLS ||
    costProvider(costConnections.find((c) => c.id === connectionId)?.integration ?? '')?.kind ===
      'ai'

  // The calls apps report count on the days no AI bill of the product covers
  // yet (a bill shows a day once the provider closes it), and only then: once
  // the bill has the day, it is the total, so nothing counts twice. Whether
  // the bill gave the product a part is read as the division stood that day,
  // the same division that landed the bill above.
  const billed = days.filter((row) => known.has(row.connectionId) && isAi(row.connectionId))
  const sharesOnDay = (connectionId: string, day: string) => divisionOn(connectionId, day).shares
  for (const row of unbilledCalls(aiDays, billed, sharesOnDay)) {
    const value = convert(row.cost * 100, 'USD', row.day, true)
    if (value)
      landed.push({
        connectionId: APP_CALLS,
        day: row.day,
        projectId: row.projectId,
        amount: value,
      })
  }
  // What apps report with `$cost` counts as it comes: no bill of those
  // providers is read yet. When one is, it takes the days it covers, as the
  // AI bills do for model calls. The prices and free tiers set in Costs price
  // the uses sent without an amount and take off what the provider gives free.
  const minorOf = (amount: number, of: string) => amount * 10 ** currencyDigits(of)
  const priced = priceUsage(usageDays as UsageDayItem[], prices, (amount, of, day) => {
    const value = convertMinor(minorOf(amount, of), of, currency, day, rates, true)
    if (value === null && amount !== 0) unconverted.add(of)
    return value
  })
  for (const row of priced.rows) {
    if (row.day < from || !row.cost) continue
    landed.push({
      connectionId: `${APP_USAGE}:${row.provider}`,
      day: row.day,
      projectId: row.projectId,
      amount: row.cost,
    })
  }
  // Expenses typed in: each charge on the day it is paid, divided by its
  // owner. A tax is a deduction from revenue (Result), not a cost.
  const revenueByMonth = new Map<string, number>()
  for (const r of monthRevenue as PaymentDay[]) {
    const key = `${r.projectId}:${r.day.slice(0, 7)}`
    revenueByMonth.set(
      key,
      (revenueByMonth.get(key) ?? 0) + convert(r.paid - r.refunded, r.currency, r.day),
    )
  }
  const ledgerContext = {
    from,
    to: today,
    projects: allProjects.map((p) => ({
      id: p.id,
      month: dayOf(p.created_at, timeZone).slice(0, 7),
    })),
    convert: (amount: number, of: string, day: string) => convert(amount, of, day),
    visitors: (day: string) => visitors.get(day),
    revenue: (projectId: string, month: string) => revenueByMonth.get(`${projectId}:${month}`) ?? 0,
  }
  const ledger = expenseLedger(
    expenses.filter((e) => e.category !== 'tax'),
    {
      ...ledgerContext,
      basis: options.basis ?? 'paid',
    },
  )
  for (const row of ledger)
    landed.push({
      connectionId: `${EXPENSES}:${row.expenseId}`,
      day: row.day,
      projectId: row.projectId,
      amount: row.amount,
      general: row.projectId === null,
    })
  const within = (day: string, a: string, b: string) => day >= a && day <= b
  const sum = (filter: (l: Landed) => boolean) =>
    landed.reduce((n, l) => (filter(l) ? n + l.amount : n), 0)
  const mine = (l: Landed) => l.projectId !== null && inScope.has(l.projectId)

  const spend = sum((l) => mine(l) && within(l.day, period.from, period.to))
  const previousSpend = sum(
    (l) => mine(l) && within(l.day, period.previous.from, period.previous.to),
  )
  const revenueOf = (rows: PaymentDay[], projectId?: string) =>
    rows
      .filter((r) => !projectId || r.projectId === projectId)
      .reduce((n, r) => n + convert(r.paid - r.refunded, r.currency, r.day), 0)
  const revenue = revenueOf(revenueNow)
  const previousRevenue = revenueOf(revenueBefore)

  const forecastOf = (filter: (l: Landed) => boolean) =>
    forecastMonth(
      sum((l) => filter(l) && within(l.day, month.from, today)),
      sum((l) => filter(l) && within(l.day, weekFrom, yesterday)),
      today,
    )
  const monthSpent = sum((l) => mine(l) && within(l.day, month.from, today))
  const scopedBudgets = budgets.filter((b) => inScope.has(b.projectId))
  const budgeted = new Set(scopedBudgets.map((b) => b.projectId))
  const budgetAmount = scopedBudgets.reduce((n, b) => n + b.amount, 0)
  const budget =
    scopedBudgets.length > 0
      ? {
          amount: budgetAmount,
          forecast: forecastOf((l) => l.projectId !== null && budgeted.has(l.projectId)),
          warn: Math.round(scopedBudgets.reduce((n, b) => n + b.warn * b.amount, 0) / budgetAmount),
          products: scopedBudgets.length,
          all: projects.every(
            (p) => budgeted.has(p.id) || !landed.some((l) => l.projectId === p.id),
          ),
        }
      : null
  const budgetLine = (projectId: string) => {
    const b = scopedBudgets.find((x) => x.projectId === projectId)
    if (!b) return null
    return {
      amount: b.amount,
      forecast: forecastOf((l) => l.projectId === projectId),
      warn: b.warn,
    }
  }

  const aiOf = (projectId: string | null, a: string, b: string) =>
    sum(
      (l) =>
        isAi(l.connectionId) &&
        within(l.day, a, b) &&
        (projectId ? l.projectId === projectId : mine(l)),
    )
  const aiToday = aiOf(null, today, today)
  const aiAverage = aiOf(null, weekFrom, yesterday) / 7
  const timesOf = (projectId: string) => {
    const avg = aiOf(projectId, weekFrom, yesterday) / 7
    const now = aiOf(projectId, today, today)
    return avg > 0 ? now / avg : null
  }

  const connectedIds = new Set([
    ...shares.map((s) => s.projectId),
    ...landed
      .filter(
        (l) =>
          (l.connectionId === APP_CALLS ||
            l.connectionId.startsWith(`${APP_USAGE}:`) ||
            l.connectionId.startsWith(`${EXPENSES}:`)) &&
          l.projectId,
      )
      .map((l) => l.projectId as string),
  ])
  const byProduct: ProductCost[] = projects.map((p) => {
    const cost = sum((l) => l.projectId === p.id && within(l.day, period.from, period.to))
    const rev = revenueOf(revenueNow, p.id)
    const times = timesOf(p.id)
    const line = budgetLine(p.id)
    return {
      project: { id: p.id, name: p.name, slug: p.slug },
      cost,
      revenue: rev,
      margin: marginOf(rev, cost),
      aiTimes: times !== null && times >= 1.5 ? Math.round(times * 10) / 10 : null,
      connected: connectedIds.has(p.id),
      budget: line ? budgetState(line) : null,
      budgetLine: line,
    }
  })
  const top = byProduct
    .filter((p) => p.aiTimes !== null)
    .sort((a, b) => (b.aiTimes ?? 0) - (a.aiTimes ?? 0))[0]

  const byProvider: ProviderCost[] = costConnections
    .filter((c) => (sharesOf.get(c.id) ?? []).some((s) => inScope.has(s.projectId)))
    .map((c) => {
      const provider = costProvider(c.integration)
      const bill = fixed.find((f) => f.connectionId === c.id)
      return {
        id: c.id,
        name: c.name,
        provider: c.integration,
        label: provider && c.name !== provider.name ? `${provider.name} · ${c.name}` : c.name,
        split: (c.split ?? 'equal') as ProviderCost['split'],
        amount: sum(
          (l) => l.connectionId === c.id && mine(l) && within(l.day, period.from, period.to),
        ),
        every: (provider
          ? provider.every <= 60
            ? 'hour'
            : 'day'
          : (bill?.every ?? 'month')) as ProviderCost['every'],
        status: provider ? c.status : 'ok',
        syncedAt: provider ? c.synced_at : null,
      }
    })
  const callsAmount = sum(
    (l) => l.connectionId === APP_CALLS && mine(l) && within(l.day, period.from, period.to),
  )
  if (callsAmount > 0)
    byProvider.push({
      id: APP_CALLS,
      name: '',
      provider: APP_CALLS,
      label: '',
      split: 'equal',
      amount: callsAmount,
      every: 'hour',
      status: 'ok',
      syncedAt: null,
    })
  const usageProviders = [...new Set(priced.rows.map((r) => r.provider))]
  for (const name of usageProviders) {
    const amount = sum(
      (l) =>
        l.connectionId === `${APP_USAGE}:${name}` &&
        mine(l) &&
        within(l.day, period.from, period.to),
    )
    if (amount !== 0)
      byProvider.push({
        id: `${APP_USAGE}:${name}`,
        name,
        provider: APP_USAGE,
        label: name,
        split: 'equal',
        amount,
        every: 'hour',
        status: 'ok',
        syncedAt: null,
      })
  }
  const expensesAmount = sum(
    (l) =>
      l.connectionId.startsWith(`${EXPENSES}:`) && mine(l) && within(l.day, period.from, period.to),
  )
  const scopedExpenses = expenses.filter(
    (e) => e.owner !== 'ignore' && expenseTouches(e, projectIds),
  )
  if (scopedExpenses.length > 0)
    byProvider.push({
      id: EXPENSES,
      name: '',
      provider: EXPENSES,
      label: '',
      split: 'equal',
      amount: expensesAmount,
      every: 'month',
      status: 'ok',
      syncedAt: null,
    })
  byProvider.sort((a, b) => b.amount - a.amount)

  // Cost and revenue per customer: what the apps reported for each customer,
  // against what the gateway received from the customer with the same id.
  const perCustomer = new Map<
    string,
    { projectId: string; id: string; revenue: number; cost: number }
  >()
  const entry = (projectId: string, id: string) => {
    const key = `${projectId}:${id}`
    let row = perCustomer.get(key)
    if (!row) {
      row = { projectId, id, revenue: 0, cost: 0 }
      perCustomer.set(key, row)
    }
    return row
  }
  const wanted = options.customers ? new Set(options.customers) : null
  if (wanted) for (const p of projects) for (const id of wanted) entry(p.id, id)
  // At list price: a free tier belongs to the provider account, not to one
  // customer, so a customer costs what its use is worth.
  for (const row of customerCosts as CustomerCostDay[]) {
    let cost = convert(minorOf(row.amount, row.currency), row.currency, row.day, true)
    if (row.unpriced > 0) {
      const price = priceFor(prices, row.projectId, row.provider, row.item)
      const terms = price ? termsOn(price, row.day) : undefined
      if (terms?.unitPrice != null)
        cost += convert(
          minorOf(row.unpriced * terms.unitPrice, terms.currency),
          terms.currency,
          row.day,
          true,
        )
    }
    entry(row.projectId, row.customer).cost += cost
  }
  // Payments keep the gateway's customer id hashed with its connection, so
  // each named customer is hashed with each connection that paid the product.
  const revenueRows = customerRevenue as CustomerRevenueDay[]
  const paidThrough = new Map<string, Set<string>>()
  for (const r of revenueRows) {
    const set = paidThrough.get(r.projectId) ?? new Set<string>()
    set.add(r.connectionId)
    paidThrough.set(r.projectId, set)
  }
  const byHash = new Map<string, string>()
  for (const c of perCustomer.values())
    for (const connectionId of paidThrough.get(c.projectId) ?? [])
      byHash.set(`${c.projectId}:${customerHash(connectionId, c.id)}`, c.id)
  for (const row of revenueRows) {
    // Only customers some app reported a cost for: the rest are Money's.
    const id = byHash.get(`${row.projectId}:${row.customer}`)
    if (id === undefined) continue
    entry(row.projectId, id).revenue += convert(row.amount, row.currency, row.day)
  }
  const customerRows: CustomerCost[] = [...perCustomer.values()]
    .map((c) => {
      const p = projects.find((x) => x.id === c.projectId)
      return {
        product: { id: c.projectId, name: p?.name ?? '', slug: p?.slug ?? '' },
        id: c.id,
        name: (names as Map<string, string>).get(`${c.projectId}:${c.id}`) ?? null,
        revenue: c.revenue,
        cost: c.cost,
        profit: c.revenue - c.cost,
        margin: marginOf(c.revenue, c.cost),
      }
    })
    .sort((a, b) => a.profit - b.profit)

  const months: MonthLine[] = []
  if (options.months) {
    const lines = new Map<string, MonthLine>()
    const line = (day: string, projectId: string | null) => {
      const key = `${day.slice(0, 7)}:${projectId ?? ''}`
      let found = lines.get(key)
      if (!found) {
        found = {
          month: day.slice(0, 7),
          projectId,
          cost: 0,
          tax: 0,
          gross: 0,
          refunded: 0,
          fee: 0,
        }
        lines.set(key, found)
      }
      return found
    }
    const inPeriod = (day: string) => within(day, period.from, period.to)
    for (const l of landed) {
      if (!inPeriod(l.day)) continue
      if (l.projectId !== null && inScope.has(l.projectId))
        line(l.day, l.projectId).cost += l.amount
      else if (l.general && projectIds === null) line(l.day, null).cost += l.amount
    }
    const taxes = expenseLedger(
      expenses.filter((e) => e.category === 'tax'),
      { ...ledgerContext, basis: 'use' },
    )
    for (const row of taxes) {
      if (!inPeriod(row.day)) continue
      if (row.projectId !== null && inScope.has(row.projectId))
        line(row.day, row.projectId).tax += row.amount
      else if (row.projectId === null && projectIds === null) line(row.day, null).tax += row.amount
    }
    for (const r of revenueNow as PaymentDay[]) {
      if (!inScope.has(r.projectId)) continue
      const target = line(r.day, r.projectId)
      target.gross += convert(r.paid, r.currency, r.day)
      target.refunded += convert(r.refunded, r.currency, r.day)
      target.fee += convert(r.fee, r.currency, r.day)
    }
    months.push(...[...lines.values()].sort((a, b) => a.month.localeCompare(b.month)))
  }

  const series = (a: string, b: string) =>
    daysBetween(a, b).map((day) => ({
      day,
      spend: sum((l) => mine(l) && l.day === day),
    }))

  return {
    timeZone,
    currency,
    projects,
    connected: projects.filter((p) => connectedIds.has(p.id)).length,
    expenses: projectIds === null ? expenses.length : scopedExpenses.length,
    general:
      projectIds === null ? sum((l) => !!l.general && within(l.day, period.from, period.to)) : 0,
    period,
    totals: { spend, revenue, margin: marginOf(revenue, spend) },
    previous: { spend: previousSpend, margin: marginOf(previousRevenue, previousSpend) },
    month: {
      spent: monthSpent,
      forecast: forecastOf(mine),
      budget,
    },
    ai: {
      period: aiOf(null, period.from, period.to),
      previous: aiOf(null, period.previous.from, period.previous.to),
      today: aiToday,
      average: aiAverage,
      top: top ? { name: top.project.name, times: top.aiTimes ?? 0 } : null,
    },
    series: series(period.from, period.to),
    previousSeries: series(period.previous.from, period.previous.to),
    byProduct,
    byProvider,
    aiCalls: {
      rows: aiUse.map((row) => {
        const p = projects.find((x) => x.id === row.projectId)
        return { ...row, product: { name: p?.name ?? '', slug: p?.slug ?? '' } }
      }),
      cost: aiUse.reduce((n, r) => n + r.cost, 0),
      calls: aiUse.reduce((n, r) => n + r.calls, 0),
      unpriced: aiUse.reduce((n, r) => n + r.unpriced, 0),
      twoPaths: aiPaths.map((row) => {
        const p = projects.find((x) => x.id === row.projectId)
        return {
          product: { name: p?.name ?? '', slug: p?.slug ?? '' },
          broadcast: row.broadcast,
          app: row.app,
          withoutId: row.withoutId,
        }
      }),
      detail: aiDetail ? nameAiDetail(aiDetail, projects, names) : EMPTY_AI_DETAIL,
    },
    usage: usageOf(usageItems, priced, period, today, projects, allProjects, prices, inScope),
    customers: wanted ? customerRows.filter((c) => wanted.has(c.id)) : customerRows.slice(0, 100),
    customerCount: customerRows.length,
    months,
    expenseParts: [
      ...landed
        .filter(
          (l) =>
            l.connectionId.startsWith(`${EXPENSES}:`) &&
            within(l.day, period.from, period.to) &&
            (mine(l) || (!!l.general && projectIds === null)),
        )
        .reduce((m, l) => {
          const id = l.connectionId.slice(EXPENSES.length + 1)
          m.set(id, (m.get(id) ?? 0) + l.amount)
          return m
        }, new Map<string, number>()),
    ].map(([expenseId, amount]) => ({ expenseId, amount })),
    unconverted: [...unconverted],
    complete,
  }
}

/**
 * The Costs usage table and free tiers: each product's items in the period,
 * at list price and after the free tier, and each price's current period.
 */
function usageOf(
  items: UsageCostItem[],
  priced: ReturnType<typeof priceUsage>,
  period: { from: string; to: string },
  today: string,
  projects: Project[],
  allProjects: Project[],
  prices: UsagePrice[],
  inScope: Set<string>,
): UsageData {
  const key = (projectId: string, provider: string, item: string) =>
    `${projectId}\u0000${provider}\u0000${item}`
  const sums = new Map<string, { list: number; cost: number; freeUnits: number; noPrice: number }>()
  for (const r of priced.rows) {
    if (r.day < period.from || r.day > period.to) continue
    const k = key(r.projectId, r.provider, r.item)
    const sum = sums.get(k) ?? { list: 0, cost: 0, freeUnits: 0, noPrice: 0 }
    sum.list += r.list
    sum.cost += r.cost
    sum.freeUnits += r.freeUnits
    sum.noPrice += r.noPrice
    sums.set(k, sum)
  }
  // One row per product, provider and item: currencies of one item add up.
  const merged = new Map<string, UsageRow>()
  for (const row of items) {
    const k = key(row.projectId, row.provider, row.item)
    const p = projects.find((x) => x.id === row.projectId)
    const was = merged.get(k)
    if (was) {
      was.events += row.events
      was.quantity += row.quantity
      was.unpriced += row.unpriced
      was.amount += row.amount
      continue
    }
    const sum = sums.get(k) ?? { list: 0, cost: 0, freeUnits: 0, noPrice: 0 }
    merged.set(k, { ...row, product: { name: p?.name ?? '', slug: p?.slug ?? '' }, ...sum })
  }
  const rows = [...merged.values()].sort((a, b) => b.list - a.list || b.events - a.events)
  const named = (id: string) => {
    const p = allProjects.find((x) => x.id === id)
    return p ? [{ id: p.id, name: p.name, slug: p.slug }] : []
  }
  const freeTiers: FreeTier[] = prices
    .filter((p) => p.products.length === 0 || p.products.some((id) => inScope.has(id)))
    .flatMap((price) => {
      const terms = termsOn(price, today)
      if (!terms) return []
      const span = periodOf(today, terms.resetDay)
      const found = priced.periods.find((x) => x.priceId === price.id && x.from === span.from)
      const state = found ? freeTierState(found) : { percent: null, state: null }
      const percent = found || (!terms.freeQuantity && !terms.freeAmount) ? state.percent : 0
      return [
        {
          id: price.id,
          provider: price.provider,
          item: price.item,
          account: price.account,
          products: price.products.flatMap(named),
          terms,
          history: price.versions.filter((v) => v !== terms).reverse(),
          period: span,
          used: found?.used ?? 0,
          freeUsed: found?.freeUsed ?? 0,
          credit: found?.credit ?? 0,
          creditUsed: found?.creditUsed ?? 0,
          list: found?.list ?? 0,
          cost: found?.cost ?? 0,
          percent,
          state: state.state,
        },
      ]
    })
  return {
    rows,
    events: rows.reduce((n, r) => n + r.events, 0),
    list: rows.reduce((n, r) => n + r.list, 0),
    cost: rows.reduce((n, r) => n + r.cost, 0),
    freeTiers,
  }
}
